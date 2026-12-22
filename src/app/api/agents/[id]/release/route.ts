import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { agents, tasks } from "@/db/schema";
import { releaseAgentSchema } from "@/lib/validations";
import { AppError } from "@/server/errors";
import { emitBoardEvent } from "@/server/events/sseBus";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import {
  attachDependenciesToTasks,
  serializeAgent,
} from "@/server/services/boardService";

export const POST = withMiddlewares(actorContextMiddleware)(async (
  req,
  ctx
) => {
  const agentId = ctx.params.id;

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    throw new AppError({
      status: 400,
      code: "INVALID_JSON",
      message: "Request body must be valid JSON.",
    });
  }

  const parsed = releaseAgentSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError({
      status: 422,
      code: "VALIDATION_ERROR",
      message: "Invalid release request payload.",
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join(".") || "_root",
        message: i.message,
      })),
    });
  }

  const { reason, targetStatus } = parsed.data;

  const { updatedAgent, releasedTasks } = await db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);

    if (!agent) {
      throw new AppError({
        status: 404,
        code: "AGENT_NOT_FOUND",
        message: `Agent '${agentId}' not found.`,
      });
    }

    const activeTasks = await tx
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.assignedAgentId, agentId),
          eq(tasks.status, "in_progress")
        )
      );

    const now = new Date();
    const updatedRows = [];
    const noteLine = `[Released by ${ctx.actorId}] ${
      reason?.trim() || `Agent '${agent.name}' task released back to ${targetStatus}.`
    }`;

    for (const activeTask of activeTasks) {
      const nextNotes = activeTask.handoffNotes?.trim()
        ? `${activeTask.handoffNotes.trim()}\n${noteLine}`
        : noteLine;

      const [updatedRow] = await tx
        .update(tasks)
        .set({
          status: targetStatus,
          assignedAgentId: null,
          handoffNotes: nextNotes,
          updatedAt: now,
        })
        .where(eq(tasks.id, activeTask.id))
        .returning();

      updatedRows.push(updatedRow);
    }

    const [nextAgent] = await tx
      .update(agents)
      .set({
        status: "idle",
        currentTaskId: null,
      })
      .where(eq(agents.id, agentId))
      .returning();

    const releasedDtos = await attachDependenciesToTasks(tx, updatedRows);

    return {
      updatedAgent: serializeAgent(nextAgent),
      releasedTasks: releasedDtos,
    };
  });

  if (releasedTasks.length > 0) {
    for (const task of releasedTasks) {
      await recordAuditAndEmit(db, {
        projectId: task.projectId,
        taskId: task.id,
        taskCode: task.code,
        actorType: ctx.actorType,
        actorId: ctx.actorId,
        eventType: "AGENT_TASK_RELEASED",
        sseType: "agent:released",
        agentId: updatedAgent.id,
        payload: {
          agentId: updatedAgent.id,
          code: task.code,
          targetStatus,
          reason: reason ?? null,
        },
      });
    }
  } else {
    emitBoardEvent({
      type: "agent:released",
      agentId: updatedAgent.id,
      data: {
        agent: updatedAgent,
        releasedCount: 0,
      },
    });
  }

  return NextResponse.json({
    agent: updatedAgent,
    releasedTasks,
  });
});
