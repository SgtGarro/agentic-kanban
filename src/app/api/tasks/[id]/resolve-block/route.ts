import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { tasks } from "@/db/schema";
import { resolveBlockSchema, type ResolveBlockInput } from "@/lib/validations";
import { AppError } from "@/server/errors";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import {
  getTaskWithDependencies,
  syncAgentStatusAfterTaskChange,
} from "@/server/services/boardService";

export const POST = withMiddlewares<ResolveBlockInput>(
  actorContextMiddleware,
  validateBody(resolveBlockSchema)
)(async (_req, ctx) => {
  const taskId = ctx.params.id;
  const body = ctx.validatedBody;

  const { updatedTask, previousQuestion } = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .limit(1);

    if (!current) {
      throw new AppError({
        status: 404,
        code: "TASK_NOT_FOUND",
        message: `Task '${taskId}' not found.`,
      });
    }

    if (current.status !== "blocked" && !current.blockerQuestion) {
      throw new AppError({
        status: 409,
        code: "TASK_NOT_BLOCKED",
        message: `Task ${current.code} is not currently blocked.`,
        llmHint:
          "Only tasks in 'blocked' status (or with an active blockerQuestion) can be resolved via resolve-block.",
      });
    }

    const questionSnapshot = current.blockerQuestion;
    const qaLines = [
      questionSnapshot ? `[Blocker Q] ${questionSnapshot}` : null,
      `[Human Answer] ${body.humanAnswer}`,
      body.handoffNote ? `[Note] ${body.handoffNote}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const nextHandoffNotes = current.handoffNotes?.trim()
      ? `${current.handoffNotes.trim()}\n\n${qaLines}`
      : qaLines;

    const targetStatus = body.targetStatus ?? "ready";
    const nextAssignedAgentId =
      targetStatus === "ready" ? null : current.assignedAgentId;

    await tx
      .update(tasks)
      .set({
        status: targetStatus,
        humanAnswer: body.humanAnswer,
        blockerQuestion: null,
        handoffNotes: nextHandoffNotes,
        assignedAgentId: nextAssignedAgentId,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));

    if (current.assignedAgentId) {
      await syncAgentStatusAfterTaskChange(tx, current.assignedAgentId);
    }

    const dto = (await getTaskWithDependencies(tx, taskId))!;
    return { updatedTask: dto, previousQuestion: questionSnapshot };
  });

  await recordAuditAndEmit(db, {
    projectId: updatedTask.projectId,
    taskId: updatedTask.id,
    taskCode: updatedTask.code,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: "TASK_BLOCK_RESOLVED",
    sseType: "task:block_resolved",
    payload: {
      code: updatedTask.code,
      previousQuestion,
      humanAnswer: body.humanAnswer,
      status: updatedTask.status,
    },
  });

  return NextResponse.json({ task: updatedTask });
});
