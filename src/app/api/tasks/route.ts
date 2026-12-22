import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { taskDependencies, tasks, type TaskRow } from "@/db/schema";
import {
  createTasksRequestSchema,
  tasksQuerySchema,
  type CreateTaskItemInput,
  type CreateTasksRequestInput,
} from "@/lib/validations";
import { AppError } from "@/server/errors";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody, validateQuery } from "@/server/middlewares/zodValidator";
import {
  attachDependenciesToTasks,
  getNextPositionInColumn,
  getNextTaskCodeNumber,
  resolveProject,
} from "@/server/services/boardService";
import type { TaskDTO, TaskPriority, TaskStatus } from "@/types/kanban";

export const GET = withMiddlewares<
  unknown,
  {
    projectId?: string;
    status?: TaskStatus;
    assignedAgentId?: string;
    priority?: TaskPriority;
  }
>(
  actorContextMiddleware,
  validateQuery(tasksQuerySchema)
)(async (_req, ctx) => {
  const q = ctx.validatedQuery;
  const conditions = [];

  if (q.projectId) {
    conditions.push(eq(tasks.projectId, q.projectId));
  }
  if (q.status) {
    conditions.push(eq(tasks.status, q.status));
  }
  if (q.assignedAgentId) {
    conditions.push(eq(tasks.assignedAgentId, q.assignedAgentId));
  }
  if (q.priority) {
    conditions.push(eq(tasks.priority, q.priority));
  }

  const rows = await db
    .select()
    .from(tasks)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(tasks.position), asc(tasks.createdAt));

  const taskDtos = await attachDependenciesToTasks(db, rows);

  return NextResponse.json({ tasks: taskDtos });
});

function isBatchRequest(
  body: CreateTasksRequestInput
): body is { projectId?: string; tasks: CreateTaskItemInput[] } {
  return "tasks" in body && Array.isArray(body.tasks);
}

export const POST = withMiddlewares<CreateTasksRequestInput>(
  actorContextMiddleware,
  validateBody(createTasksRequestSchema)
)(async (_req, ctx) => {
  const body = ctx.validatedBody;
  const batchMode = isBatchRequest(body);
  const items: CreateTaskItemInput[] = batchMode ? body.tasks : [body];
  const requestedProjectId =
    body.projectId ?? items.find((i) => i.projectId)?.projectId;

  const { projectId, createdTasks } = await db.transaction(async (tx) => {
    const project = await resolveProject(tx, {
      projectId: requestedProjectId,
    });

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`${project.id}:codes`}))`
    );

    let nextCodeNum = await getNextTaskCodeNumber(tx, project.id);

    const existingProjectTasks = await tx
      .select({ id: tasks.id, code: tasks.code })
      .from(tasks)
      .where(eq(tasks.projectId, project.id));

    const codeToId = new Map<string, string>(
      existingProjectTasks.map((t) => [t.code.toUpperCase(), t.id])
    );
    const validProjectTaskIds = new Set<string>(
      existingProjectTasks.map((t) => t.id)
    );
    const tempIdToId = new Map<string, string>();
    const nextPosByStatus = new Map<TaskStatus, number>();

    const insertedRows: Array<{
      row: TaskRow;
      input: CreateTaskItemInput;
    }> = [];

    for (const item of items) {
      const status = item.status ?? "backlog";
      let position = item.position;
      if (position === undefined) {
        if (!nextPosByStatus.has(status)) {
          const basePos = await getNextPositionInColumn(tx, project.id, status);
          nextPosByStatus.set(status, basePos);
        }
        position = nextPosByStatus.get(status)!;
        nextPosByStatus.set(status, position + 1000);
      }

      const code = `KAN-${nextCodeNum++}`;
      const [inserted] = await tx
        .insert(tasks)
        .values({
          projectId: project.id,
          code,
          title: item.title,
          description: item.description ?? "",
          type: item.type ?? "feature",
          status,
          priority: item.priority ?? "medium",
          position,
          assignedAgentId: item.assignedAgentId ?? null,
          requiresHumanReview: item.requiresHumanReview ?? false,
          acceptanceCriteria: item.acceptanceCriteria ?? [],
          targetFiles: item.targetFiles ?? [],
          filesTouched: item.filesTouched ?? [],
          blockerQuestion: item.blockerQuestion ?? null,
          handoffNotes: item.handoffNotes ?? null,
        })
        .returning();

      codeToId.set(inserted.code.toUpperCase(), inserted.id);
      validProjectTaskIds.add(inserted.id);
      if (item.tempId) {
        tempIdToId.set(item.tempId, inserted.id);
      }
      insertedRows.push({ row: inserted, input: item });
    }

    const dependencyPairs: Array<{ taskId: string; dependsOnTaskId: string }> =
      [];

    for (const { row, input } of insertedRows) {
      const depSet = new Set<string>();

      for (const depId of input.dependsOnTaskIds ?? []) {
        if (!validProjectTaskIds.has(depId)) {
          throw new AppError({
            status: 422,
            code: "INVALID_DEPENDENCY",
            message: `Dependency taskId '${depId}' does not exist in project '${project.id}'.`,
            llmHint:
              "Reference valid task UUIDs from the same project, or use dependsOnTempIds / dependsOnCodes.",
          });
        }
        depSet.add(depId);
      }

      for (const tempId of input.dependsOnTempIds ?? []) {
        const resolved = tempIdToId.get(tempId);
        if (!resolved) {
          throw new AppError({
            status: 422,
            code: "INVALID_DEPENDENCY",
            message: `Dependency tempId '${tempId}' was not found in this batch.`,
            llmHint:
              "Ensure every entry in dependsOnTempIds matches the 'tempId' field of another task in the same batch.",
          });
        }
        depSet.add(resolved);
      }

      for (const depCode of input.dependsOnCodes ?? []) {
        const resolved = codeToId.get(depCode.toUpperCase());
        if (!resolved) {
          throw new AppError({
            status: 422,
            code: "INVALID_DEPENDENCY",
            message: `Dependency task code '${depCode}' was not found in project '${project.slug}'.`,
            llmHint:
              "Use an existing task code like 'KAN-1' from this project.",
          });
        }
        depSet.add(resolved);
      }

      depSet.delete(row.id);

      for (const dependsOnTaskId of depSet) {
        dependencyPairs.push({ taskId: row.id, dependsOnTaskId });
      }
    }

    if (dependencyPairs.length > 0) {
      await tx
        .insert(taskDependencies)
        .values(dependencyPairs)
        .onConflictDoNothing();
    }

    const dtos = await attachDependenciesToTasks(
      tx,
      insertedRows.map((entry) => entry.row)
    );

    return { projectId: project.id, createdTasks: dtos };
  });

  if (batchMode) {
    await recordAuditAndEmit(db, {
      projectId,
      taskId: createdTasks[0]?.id ?? null,
      taskCode: createdTasks[0]?.code ?? null,
      actorType: ctx.actorType,
      actorId: ctx.actorId,
      eventType: "TASKS_BATCH_CREATED",
      sseType: "tasks:batch_created",
      payload: {
        count: createdTasks.length,
        codes: createdTasks.map((t) => t.code),
      },
    });

    return NextResponse.json(
      { tasks: createdTasks, count: createdTasks.length },
      { status: 201 }
    );
  }

  const singleTask: TaskDTO = createdTasks[0];
  await recordAuditAndEmit(db, {
    projectId,
    taskId: singleTask.id,
    taskCode: singleTask.code,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: "TASK_CREATED",
    sseType: "task:created",
    payload: {
      code: singleTask.code,
      title: singleTask.title,
      status: singleTask.status,
      priority: singleTask.priority,
    },
  });

  return NextResponse.json({ task: singleTask }, { status: 201 });
});
