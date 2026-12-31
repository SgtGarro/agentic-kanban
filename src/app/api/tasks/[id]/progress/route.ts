import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { tasks } from "@/db/schema";
import { normalizeFilePath } from "@/lib/utils";
import {
  updateTaskProgressSchema,
  type UpdateTaskProgressInput,
} from "@/lib/validations";
import { AppError } from "@/server/errors";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import { getTaskWithDependencies } from "@/server/services/boardService";

export const PATCH = withMiddlewares<UpdateTaskProgressInput>(
  actorContextMiddleware,
  validateBody(updateTaskProgressSchema)
)(async (_req, ctx) => {
  const taskId = ctx.params.id;
  const body = ctx.validatedBody;

  const [current] = await db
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

  const nextCriteria = (current.acceptanceCriteria ?? []).map((c) => ({ ...c }));
  const updatedCriterionIds: string[] = [];

  const applySingleUpdate = (update: {
    id?: string;
    index?: number;
    done: boolean;
  }) => {
    if (update.id !== undefined) {
      const target = nextCriteria.find((c) => c.id === update.id);
      if (!target) {
        throw new AppError({
          status: 422,
          code: "CRITERION_NOT_FOUND",
          message: `Acceptance criterion with id '${update.id}' not found on task ${current.code}.`,
          llmHint: `Valid criterion IDs for ${current.code}: ${
            nextCriteria.map((c) => c.id).join(", ") || "none"
          }.`,
        });
      }
      target.done = update.done;
      updatedCriterionIds.push(target.id);
    } else if (update.index !== undefined) {
      if (update.index < 0 || update.index >= nextCriteria.length) {
        throw new AppError({
          status: 422,
          code: "CRITERION_INDEX_OUT_OF_RANGE",
          message: `Criterion index ${update.index} is out of range (0..${Math.max(
            0,
            nextCriteria.length - 1
          )}).`,
          llmHint: `Use a 0-based index less than ${nextCriteria.length}.`,
        });
      }
      nextCriteria[update.index].done = update.done;
      updatedCriterionIds.push(nextCriteria[update.index].id);
    }
  };

  if (body.criterionId !== undefined || body.criterionIndex !== undefined) {
    applySingleUpdate({
      id: body.criterionId,
      index: body.criterionIndex,
      done: body.done ?? true,
    });
  }

  if (body.criteriaUpdates) {
    for (const entry of body.criteriaUpdates) {
      applySingleUpdate(entry);
    }
  }

  const existingFiles = current.filesTouched ?? [];
  const mergedFiles = [...existingFiles];
  const seenNormalized = new Set(existingFiles.map(normalizeFilePath));
  const addedFiles: string[] = [];

  for (const file of body.filesTouched ?? []) {
    const norm = normalizeFilePath(file);
    if (norm && !seenNormalized.has(norm)) {
      seenNormalized.add(norm);
      mergedFiles.push(file);
      addedFiles.push(file);
    }
  }

  const noteParts = [body.logNote, body.handoffNote].filter(
    (n): n is string => Boolean(n && n.trim())
  );
  const uniqueNoteParts = Array.from(new Set(noteParts.map((n) => n.trim())));
  const noteText = uniqueNoteParts.length > 0 ? uniqueNoteParts.join(" | ") : undefined;
  let nextHandoffNotes = current.handoffNotes;
  if (noteText) {
    const stamped = `[${ctx.actorId}] ${noteText}`;
    nextHandoffNotes = nextHandoffNotes?.trim()
      ? `${nextHandoffNotes.trim()}\n${stamped}`
      : stamped;
  }

  await db
    .update(tasks)
    .set({
      acceptanceCriteria: nextCriteria,
      filesTouched: mergedFiles,
      handoffNotes: nextHandoffNotes,
      updatedAt: new Date(),
    })
    .where(eq(tasks.id, taskId));

  const updatedTask = (await getTaskWithDependencies(db, taskId))!;
  const completedCount = updatedTask.acceptanceCriteria.filter(
    (c) => c.done
  ).length;
  const totalCount = updatedTask.acceptanceCriteria.length;

  await recordAuditAndEmit(db, {
    projectId: updatedTask.projectId,
    taskId: updatedTask.id,
    taskCode: updatedTask.code,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: "TASK_PROGRESS",
    sseType: "task:progress",
    agentId: updatedTask.assignedAgentId ?? undefined,
    payload: {
      code: updatedTask.code,
      completedCriteria: completedCount,
      totalCriteria: totalCount,
      updatedCriterionIds,
      filesTouchedAdded: addedFiles,
      note: noteText ?? null,
    },
  });

  return NextResponse.json({
    task: updatedTask,
    progress: {
      completed: completedCount,
      total: totalCount,
    },
  });
});
