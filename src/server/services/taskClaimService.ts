import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, taskEvents, tasks } from "@/db/schema";
import { AppError } from "@/server/errors";
import { emitBoardEvent } from "@/server/events/sseBus";
import {
  detectFileCollisions,
  wipLimitGuard,
} from "@/server/middlewares/guardrails";
import {
  getTaskWithDependencies,
  resolveProject,
  serializeAgent,
} from "@/server/services/boardService";
import type {
  ActorType,
  AgentDTO,
  TaskDTO,
  TaskEventDTO,
  TaskType,
} from "@/types/kanban";

export interface ClaimNextTaskParams {
  projectId?: string;
  projectSlug?: string;
  agentId: string;
  agentName?: string;
  agentRole?: string;
  preferredTypes?: TaskType[];
  actorType?: ActorType;
}

export interface SkippedCollisionInfo {
  taskId: string;
  code: string;
  conflictingFiles: string[];
  conflictingTaskCodes: string[];
}

export interface ClaimNextTaskResult {
  claimed: boolean;
  task: TaskDTO | null;
  agent: AgentDTO;
  reason?: "NO_ELIGIBLE_TASKS" | "ALL_READY_TASKS_COLLIDE";
  skippedDueToCollision: SkippedCollisionInfo[];
}

export async function claimNextTask(
  params: ClaimNextTaskParams
): Promise<ClaimNextTaskResult> {
  if (!params.agentId.trim()) {
    throw new AppError({
      status: 422,
      code: "AGENT_ID_REQUIRED",
      message: "agentId is required to claim a task.",
      llmHint:
        "Pass 'agentId' in the JSON body or set the 'x-agent-id' HTTP header.",
    });
  }

  let ssePayloadToEmit:
    | {
        projectId: string;
        taskId: string;
        agentId: string;
        event: TaskEventDTO;
        task: TaskDTO;
      }
    | null = null;

  const result = await db.transaction(async (tx) => {
    const project = await resolveProject(tx, {
      projectId: params.projectId,
      projectSlug: params.projectSlug,
    });

    // Serialize claim checks per project to prevent concurrent file-collision races
    // while still using FOR UPDATE SKIP LOCKED on task rows.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${project.id}))`);

    const now = new Date();
    await tx
      .insert(agents)
      .values({
        id: params.agentId,
        name: params.agentName || params.agentId,
        role: params.agentRole || "developer",
        status: "idle",
        lastHeartbeatAt: now,
      })
      .onConflictDoUpdate({
        target: agents.id,
        set: {
          lastHeartbeatAt: now,
          ...(params.agentName ? { name: params.agentName } : {}),
          ...(params.agentRole ? { role: params.agentRole } : {}),
        },
      });

    // Lock the agent row to prevent concurrent WIP limit races for the same agent
    await tx.execute(
      sql`SELECT id FROM agents WHERE id = ${params.agentId} FOR UPDATE`
    );

    await wipLimitGuard(tx, {
      projectId: project.id,
      agentId: params.agentId,
      actorType: params.actorType ?? "agent",
    });

    const excludedIds: string[] = [];
    const skippedDueToCollision: SkippedCollisionInfo[] = [];
    let claimedTaskRowId: string | null = null;

    while (true) {
      const exclusionClause =
        excludedIds.length > 0
          ? sql`AND t.id NOT IN (${sql.join(
              excludedIds.map((id) => sql`${id}::uuid`),
              sql`, `
            )})`
          : sql``;

      const typeFilterClause =
        params.preferredTypes && params.preferredTypes.length > 0
          ? sql`AND t.type IN (${sql.join(
              params.preferredTypes.map((tp) => sql`${tp}`),
              sql`, `
            )})`
          : sql``;

      const candidateRes = await tx.execute<{
        id: string;
        code: string;
        target_files: string[] | null;
      }>(sql`
        SELECT t.id, t.code, t.target_files
        FROM tasks t
        WHERE t.project_id = ${project.id}
          AND t.status = 'ready'
          ${exclusionClause}
          ${typeFilterClause}
          AND NOT EXISTS (
            SELECT 1
            FROM task_dependencies td
            JOIN tasks dep ON dep.id = td.depends_on_task_id
            WHERE td.task_id = t.id
              AND dep.status <> 'done'
          )
        ORDER BY
          CASE t.priority
            WHEN 'critical' THEN 1
            WHEN 'high' THEN 2
            WHEN 'medium' THEN 3
            ELSE 4
          END ASC,
          t.position ASC,
          t.created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `);

      const candidate = candidateRes.rows[0];
      if (!candidate) {
        break;
      }

      const targetFiles = Array.isArray(candidate.target_files)
        ? candidate.target_files
        : [];

      const collision = await detectFileCollisions(tx, {
        projectId: project.id,
        targetFiles,
        excludeTaskId: candidate.id,
        agentId: params.agentId,
      });

      if (collision.hasCollision) {
        excludedIds.push(candidate.id);
        skippedDueToCollision.push({
          taskId: candidate.id,
          code: candidate.code,
          conflictingFiles: collision.conflictingFiles,
          conflictingTaskCodes: collision.conflictingTasks.map((c) => c.code),
        });
        continue;
      }

      claimedTaskRowId = candidate.id;
      break;
    }

    if (!claimedTaskRowId) {
      const [agentRow] = await tx
        .select()
        .from(agents)
        .where(eq(agents.id, params.agentId))
        .limit(1);

      return {
        claimed: false,
        task: null,
        agent: serializeAgent(agentRow),
        reason:
          skippedDueToCollision.length > 0
            ? ("ALL_READY_TASKS_COLLIDE" as const)
            : ("NO_ELIGIBLE_TASKS" as const),
        skippedDueToCollision,
      };
    }

    const [updatedTask] = await tx
      .update(tasks)
      .set({
        status: "in_progress",
        assignedAgentId: params.agentId,
        updatedAt: now,
      })
      .where(eq(tasks.id, claimedTaskRowId))
      .returning();

    const [updatedAgent] = await tx
      .update(agents)
      .set({
        status: "working",
        currentTaskId: updatedTask.id,
        lastHeartbeatAt: now,
      })
      .where(eq(agents.id, params.agentId))
      .returning();

    const [insertedEvent] = await tx
      .insert(taskEvents)
      .values({
        projectId: project.id,
        taskId: updatedTask.id,
        actorType: params.actorType ?? "agent",
        actorId: params.agentId,
        eventType: "TASK_CLAIMED",
        payload: {
          code: updatedTask.code,
          title: updatedTask.title,
          agentId: params.agentId,
          skippedDueToCollisionCount: skippedDueToCollision.length,
        },
      })
      .returning();

    const taskDto = (await getTaskWithDependencies(tx, updatedTask.id))!;
    const eventDto: TaskEventDTO = {
      id: insertedEvent.id,
      projectId: insertedEvent.projectId,
      taskId: insertedEvent.taskId,
      taskCode: updatedTask.code,
      actorType: insertedEvent.actorType,
      actorId: insertedEvent.actorId,
      eventType: insertedEvent.eventType,
      payload: insertedEvent.payload ?? {},
      createdAt: insertedEvent.createdAt.toISOString(),
    };

    ssePayloadToEmit = {
      projectId: project.id,
      taskId: updatedTask.id,
      agentId: params.agentId,
      event: eventDto,
      task: taskDto,
    };

    return {
      claimed: true,
      task: taskDto,
      agent: serializeAgent(updatedAgent),
      skippedDueToCollision,
    };
  });

  if (ssePayloadToEmit) {
    const payload = ssePayloadToEmit as {
      projectId: string;
      taskId: string;
      agentId: string;
      event: TaskEventDTO;
      task: TaskDTO;
    };
    emitBoardEvent({
      type: "task:claimed",
      projectId: payload.projectId,
      taskId: payload.taskId,
      agentId: payload.agentId,
      event: payload.event,
      data: {
        task: payload.task,
      },
    });
  }

  return result;
}
