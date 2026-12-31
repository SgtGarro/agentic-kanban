import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { taskDependencies, taskEvents, tasks } from "@/db/schema";
import { updateTaskSchema, type UpdateTaskInput } from "@/lib/validations";
import { AppError } from "@/server/errors";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import {
  dodGuard,
  fileCollisionGuard,
  stateTransitionGuard,
  wipLimitGuard,
} from "@/server/middlewares/guardrails";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import {
  getTaskWithDependencies,
  serializeTaskEvent,
  syncAgentStatusAfterTaskChange,
} from "@/server/services/boardService";
import type { BoardSSEEventType, TaskStatus } from "@/types/kanban";

function appendNote(
  existing: string | null | undefined,
  addition: string
): string {
  const trimmed = addition.trim();
  if (!trimmed) return existing ?? "";
  if (!existing || !existing.trim()) return trimmed;
  return `${existing.trim()}\n\n${trimmed}`;
}

export const GET = withMiddlewares(actorContextMiddleware)(async (
  _req,
  ctx
) => {
  const taskId = ctx.params.id;
  const task = await getTaskWithDependencies(db, taskId);

  if (!task) {
    throw new AppError({
      status: 404,
      code: "TASK_NOT_FOUND",
      message: `Task '${taskId}' not found.`,
    });
  }

  const events = await db
    .select()
    .from(taskEvents)
    .where(eq(taskEvents.taskId, taskId))
    .orderBy(desc(taskEvents.createdAt))
    .limit(50);

  const codeMap = new Map([[task.id, task.code]]);

  return NextResponse.json({
    task,
    events: events.map((e) => serializeTaskEvent(e, codeMap)),
  });
});

export const PATCH = withMiddlewares<UpdateTaskInput>(
  actorContextMiddleware,
  validateBody(updateTaskSchema)
)(async (_req, ctx) => {
  const taskId = ctx.params.id;
  const body = ctx.validatedBody;

  const { updatedTask, auditMeta } = await db.transaction(async (tx) => {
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

    let nextStatus: TaskStatus = body.status ?? current.status;
    let nextAssignedAgentId: string | null =
      body.assignedAgentId !== undefined
        ? body.assignedAgentId
        : current.assignedAgentId;
    let nextHandoffNotes =
      body.handoffNotes !== undefined
        ? body.handoffNotes
        : current.handoffNotes;
    let nextBlockerQuestion =
      body.blockerQuestion !== undefined
        ? body.blockerQuestion
        : current.blockerQuestion;
    const nextHumanAnswer =
      body.humanAnswer !== undefined ? body.humanAnswer : current.humanAnswer;

    if (
      ctx.actorType === "agent" &&
      current.requiresHumanReview &&
      body.requiresHumanReview === false
    ) {
      throw new AppError({
        status: 403,
        code: "HUMAN_REVIEW_REQUIRED",
        message: "Only a human can disable requiresHumanReview on a task.",
        llmHint:
          "Leave requiresHumanReview=true and submit the task to 'review' for human approval.",
      });
    }

    if (body.reviewAction === "approve") {
      if (ctx.actorType === "agent" && current.requiresHumanReview) {
        throw new AppError({
          status: 403,
          code: "HUMAN_REVIEW_REQUIRED",
          message: "Only a human reviewer can approve this task.",
          llmHint: "Wait for a human to approve the task from the Kanban UI.",
        });
      }
      nextStatus = "done";
      if (body.reviewFeedback) {
        nextHandoffNotes = appendNote(
          nextHandoffNotes,
          `[Human Approved] ${body.reviewFeedback}`
        );
      }
    } else if (body.reviewAction === "reject") {
      nextStatus = "ready";
      nextAssignedAgentId = null;
      const feedback =
        body.reviewFeedback?.trim() || "Changes requested during review.";
      nextHandoffNotes = appendNote(
        nextHandoffNotes,
        `[Review Feedback] ${feedback}`
      );
    }

    // If a human resolves a blocker via PATCH (providing humanAnswer while moving out of blocked)
    if (
      current.status === "blocked" &&
      nextStatus !== "blocked" &&
      body.humanAnswer &&
      body.blockerQuestion === undefined
    ) {
      nextBlockerQuestion = null;
    }

    const nextCriteria =
      body.acceptanceCriteria ?? current.acceptanceCriteria ?? [];
    const nextTargetFiles = body.targetFiles ?? current.targetFiles ?? [];
    const nextCompletionSummary =
      body.completionSummary !== undefined
        ? body.completionSummary
        : current.completionSummary;

    stateTransitionGuard({
      currentTask: current,
      nextStatus,
      blockerQuestion: nextBlockerQuestion,
    });

    dodGuard({
      currentTask: {
        requiresHumanReview:
          body.requiresHumanReview ?? current.requiresHumanReview,
        acceptanceCriteria: current.acceptanceCriteria,
        completionSummary: current.completionSummary,
      },
      nextStatus: nextStatus !== current.status ? nextStatus : body.status,
      nextAcceptanceCriteria: nextCriteria,
      nextCompletionSummary,
      actorType: ctx.actorType,
    });

    if (nextStatus === "in_progress") {
      if (nextAssignedAgentId) {
        await wipLimitGuard(tx, {
          projectId: current.projectId,
          agentId: nextAssignedAgentId,
          excludeTaskId: current.id,
          actorType: ctx.actorType,
          force: body.force,
        });
      }

      await fileCollisionGuard(tx, {
        projectId: current.projectId,
        targetFiles: nextTargetFiles,
        excludeTaskId: current.id,
        agentId: nextAssignedAgentId,
        actorType: ctx.actorType,
        force: body.force,
      });
    }

    const now = new Date();
    await tx
      .update(tasks)
      .set({
        title: body.title ?? current.title,
        description: body.description ?? current.description,
        type: body.type ?? current.type,
        status: nextStatus,
        priority: body.priority ?? current.priority,
        position: body.position ?? current.position,
        assignedAgentId: nextAssignedAgentId,
        requiresHumanReview:
          body.requiresHumanReview ?? current.requiresHumanReview,
        acceptanceCriteria: nextCriteria,
        targetFiles: nextTargetFiles,
        filesTouched: body.filesTouched ?? current.filesTouched,
        blockerQuestion: nextBlockerQuestion,
        humanAnswer: nextHumanAnswer,
        handoffNotes: nextHandoffNotes,
        completionSummary: nextCompletionSummary,
        updatedAt: now,
      })
      .where(eq(tasks.id, taskId));

    if (body.dependsOnTaskIds !== undefined) {
      await tx
        .delete(taskDependencies)
        .where(eq(taskDependencies.taskId, taskId));

      const uniqueDeps = Array.from(new Set(body.dependsOnTaskIds)).filter(
        (depId) => depId !== taskId
      );

      if (uniqueDeps.length > 0) {
        const validDeps = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.projectId, current.projectId),
              inArray(tasks.id, uniqueDeps)
            )
          );
        const validDepIds = new Set(validDeps.map((d) => d.id));
        const invalidDepId = uniqueDeps.find((depId) => !validDepIds.has(depId));
        if (invalidDepId) {
          throw new AppError({
            status: 422,
            code: "INVALID_DEPENDENCY",
            message: `Dependency taskId '${invalidDepId}' does not exist in project '${current.projectId}'.`,
            llmHint:
              "Reference valid task UUIDs belonging to the same project.",
          });
        }

        await tx
          .insert(taskDependencies)
          .values(
            uniqueDeps.map((dependsOnTaskId) => ({
              taskId,
              dependsOnTaskId,
            }))
          )
          .onConflictDoNothing();
      }
    }

    // Keep agent statuses consistent whenever status or assignment changes
    const affectedAgentIds = new Set<string>();
    if (current.assignedAgentId) affectedAgentIds.add(current.assignedAgentId);
    if (nextAssignedAgentId) affectedAgentIds.add(nextAssignedAgentId);

    for (const agentId of affectedAgentIds) {
      await syncAgentStatusAfterTaskChange(tx, agentId);
    }

    const dto = (await getTaskWithDependencies(tx, taskId))!;

    let eventType = "TASK_UPDATED";
    let sseType: BoardSSEEventType = "task:updated";

    if (
      ctx.actorType === "agent" &&
      current.requiresHumanReview &&
      body.requiresHumanReview === false
    ) {
      throw new AppError({
        status: 403,
        code: "HUMAN_REVIEW_REQUIRED",
        message: "Only a human can disable requiresHumanReview on a task.",
        llmHint:
          "Leave requiresHumanReview=true and submit the task to 'review' for human approval.",
      });
    }

    if (body.reviewAction === "approve") {
      eventType = "TASK_REVIEW_APPROVED";
      sseType = "task:reviewed";
    } else if (body.reviewAction === "reject") {
      eventType = "TASK_REVIEW_REJECTED";
      sseType = "task:reviewed";
    } else if (nextStatus === "blocked" && current.status !== "blocked") {
      eventType = "TASK_BLOCKED";
      sseType = "task:blocked";
    } else if (nextStatus === "review" && current.status !== "review") {
      eventType = "TASK_SUBMITTED_FOR_REVIEW";
      sseType = "task:reviewed";
    } else if (nextStatus === "done" && current.status !== "done") {
      eventType = "TASK_COMPLETED";
      sseType = "task:updated";
    }

    return {
      updatedTask: dto,
      auditMeta: {
        projectId: current.projectId,
        taskId: current.id,
        taskCode: current.code,
        eventType,
        sseType,
        agentId: nextAssignedAgentId ?? current.assignedAgentId ?? undefined,
        payload: {
          code: dto.code,
          fromStatus: current.status,
          toStatus: dto.status,
          assignedAgentId: dto.assignedAgentId,
          ...(nextStatus === "blocked"
            ? { blockerQuestion: dto.blockerQuestion }
            : {}),
          ...(body.reviewAction
            ? {
                reviewAction: body.reviewAction,
                reviewFeedback: body.reviewFeedback ?? null,
              }
            : {}),
        },
      },
    };
  });

  await recordAuditAndEmit(db, {
    projectId: auditMeta.projectId,
    taskId: auditMeta.taskId,
    taskCode: auditMeta.taskCode,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: auditMeta.eventType,
    sseType: auditMeta.sseType,
    agentId: auditMeta.agentId,
    payload: auditMeta.payload,
  });

  return NextResponse.json({ task: updatedTask });
});

export const DELETE = withMiddlewares(actorContextMiddleware)(async (
  _req,
  ctx
) => {
  const taskId = ctx.params.id;

  const deleted = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .limit(1);

    if (!existing) {
      throw new AppError({
        status: 404,
        code: "TASK_NOT_FOUND",
        message: `Task '${taskId}' not found.`,
      });
    }

    await tx.delete(tasks).where(eq(tasks.id, taskId));

    if (existing.assignedAgentId) {
      await syncAgentStatusAfterTaskChange(tx, existing.assignedAgentId);
    }

    return existing;
  });

  await recordAuditAndEmit(db, {
    projectId: deleted.projectId,
    taskId: null,
    taskCode: deleted.code,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: "TASK_DELETED",
    sseType: "task:deleted",
    agentId: deleted.assignedAgentId ?? undefined,
    payload: {
      deletedTaskId: deleted.id,
      code: deleted.code,
      title: deleted.title,
    },
  });

  return NextResponse.json({ deleted: true, id: deleted.id });
});
