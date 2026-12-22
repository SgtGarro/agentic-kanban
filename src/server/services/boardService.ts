import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import {
  agents,
  projects,
  taskDependencies,
  taskEvents,
  tasks,
  type AgentRow,
  type ProjectRow,
  type TaskEventRow,
  type TaskRow,
} from "@/db/schema";
import { AppError } from "@/server/errors";
import type {
  AgentDTO,
  BoardSnapshotDTO,
  ProjectDTO,
  TaskDTO,
  TaskEventDTO,
  TaskStatus,
} from "@/types/kanban";

export function serializeProject(row: ProjectRow): ProjectDTO {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    repoPath: row.repoPath ?? null,
    wipLimitPerAgent: row.wipLimitPerAgent,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeAgent(row: AgentRow): AgentDTO {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    status: row.status,
    currentTaskId: row.currentTaskId ?? null,
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeTask(
  row: TaskRow,
  dependsOnTaskIds: string[] = []
): TaskDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    code: row.code,
    title: row.title,
    description: row.description,
    type: row.type,
    status: row.status,
    priority: row.priority,
    position: row.position,
    assignedAgentId: row.assignedAgentId ?? null,
    requiresHumanReview: row.requiresHumanReview,
    acceptanceCriteria: row.acceptanceCriteria ?? [],
    targetFiles: row.targetFiles ?? [],
    filesTouched: row.filesTouched ?? [],
    blockerQuestion: row.blockerQuestion ?? null,
    humanAnswer: row.humanAnswer ?? null,
    handoffNotes: row.handoffNotes ?? null,
    completionSummary: row.completionSummary ?? null,
    dependsOnTaskIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeTaskEvent(
  row: TaskEventRow,
  taskCodeMap?: Map<string, string>
): TaskEventDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId ?? null,
    taskCode: row.taskId ? (taskCodeMap?.get(row.taskId) ?? null) : null,
    actorType: row.actorType,
    actorId: row.actorId,
    eventType: row.eventType,
    payload: row.payload ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export async function resolveProject(
  dbOrTx: DbOrTx,
  options?: { projectId?: string; projectSlug?: string }
): Promise<ProjectRow> {
  if (options?.projectId) {
    const [found] = await dbOrTx
      .select()
      .from(projects)
      .where(eq(projects.id, options.projectId))
      .limit(1);
    if (!found) {
      throw new AppError({
        status: 404,
        code: "PROJECT_NOT_FOUND",
        message: `Project '${options.projectId}' not found.`,
        llmHint:
          "Call GET /api/projects to list available project IDs or create a new project with POST /api/projects.",
      });
    }
    return found;
  }

  if (options?.projectSlug) {
    const [found] = await dbOrTx
      .select()
      .from(projects)
      .where(eq(projects.slug, options.projectSlug))
      .limit(1);
    if (!found) {
      throw new AppError({
        status: 404,
        code: "PROJECT_NOT_FOUND",
        message: `Project with slug '${options.projectSlug}' not found.`,
        llmHint:
          "Call GET /api/projects to inspect valid project slugs.",
      });
    }
    return found;
  }

  const [first] = await dbOrTx
    .select()
    .from(projects)
    .orderBy(asc(projects.createdAt))
    .limit(1);

  if (!first) {
    throw new AppError({
      status: 404,
      code: "NO_PROJECTS",
      message: "No projects exist yet.",
      llmHint: "Create a project first using POST /api/projects.",
    });
  }

  return first;
}

export async function getNextTaskCodeNumber(
  dbOrTx: DbOrTx,
  projectId: string
): Promise<number> {
  const rows = await dbOrTx
    .select({ code: tasks.code })
    .from(tasks)
    .where(eq(tasks.projectId, projectId));

  let maxNum = 0;
  for (const row of rows) {
    const match = /(\d+)$/.exec(row.code);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (!Number.isNaN(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }
  return maxNum + 1;
}

export async function getNextPositionInColumn(
  dbOrTx: DbOrTx,
  projectId: string,
  status: TaskStatus
): Promise<number> {
  const result = await dbOrTx
    .select({
      maxPos: sql<number | null>`MAX(${tasks.position})`,
    })
    .from(tasks)
    .where(
      sql`${tasks.projectId} = ${projectId} AND ${tasks.status} = ${status}`
    );

  const maxPos = result[0]?.maxPos;
  return (maxPos ?? 0) + 1000;
}

export async function getTaskWithDependencies(
  dbOrTx: DbOrTx,
  taskId: string
): Promise<TaskDTO | null> {
  const [task] = await dbOrTx
    .select()
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .limit(1);

  if (!task) return null;

  const deps = await dbOrTx
    .select({ dependsOnTaskId: taskDependencies.dependsOnTaskId })
    .from(taskDependencies)
    .where(eq(taskDependencies.taskId, taskId));

  return serializeTask(
    task,
    deps.map((d) => d.dependsOnTaskId)
  );
}

export async function attachDependenciesToTasks(
  dbOrTx: DbOrTx,
  taskRows: TaskRow[]
): Promise<TaskDTO[]> {
  if (taskRows.length === 0) return [];

  const taskIds = taskRows.map((t) => t.id);
  const depRows = await dbOrTx
    .select()
    .from(taskDependencies)
    .where(inArray(taskDependencies.taskId, taskIds));

  const depMap = new Map<string, string[]>();
  for (const dep of depRows) {
    const list = depMap.get(dep.taskId) ?? [];
    list.push(dep.dependsOnTaskId);
    depMap.set(dep.taskId, list);
  }

  return taskRows.map((row) => serializeTask(row, depMap.get(row.id) ?? []));
}

export async function syncAgentStatusAfterTaskChange(
  dbOrTx: DbOrTx,
  agentId: string | null | undefined
): Promise<AgentRow | null> {
  if (!agentId) return null;

  const [existingAgent] = await dbOrTx
    .select()
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);

  if (!existingAgent) return null;

  const activeTasks = await dbOrTx
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      sql`${tasks.assignedAgentId} = ${agentId} AND ${tasks.status} = 'in_progress'`
    )
    .orderBy(desc(tasks.updatedAt))
    .limit(1);

  const nextCurrentTaskId = activeTasks[0]?.id ?? null;
  const nextStatus = nextCurrentTaskId ? "working" : "idle";

  const [updated] = await dbOrTx
    .update(agents)
    .set({
      currentTaskId: nextCurrentTaskId,
      status: nextStatus,
      lastHeartbeatAt: new Date(),
    })
    .where(eq(agents.id, agentId))
    .returning();

  return updated ?? null;
}

export async function getBoardSnapshot(
  dbOrTx: DbOrTx,
  options?: { projectId?: string; projectSlug?: string; eventLimit?: number }
): Promise<BoardSnapshotDTO> {
  const project = await resolveProject(dbOrTx, options);
  const eventLimit = options?.eventLimit ?? 50;

  const [projectTasks, allAgents, events] = await Promise.all([
    dbOrTx
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, project.id))
      .orderBy(asc(tasks.position), asc(tasks.createdAt)),
    dbOrTx.select().from(agents).orderBy(desc(agents.lastHeartbeatAt)),
    dbOrTx
      .select()
      .from(taskEvents)
      .where(eq(taskEvents.projectId, project.id))
      .orderBy(desc(taskEvents.createdAt))
      .limit(eventLimit),
  ]);

  const taskDtos = await attachDependenciesToTasks(dbOrTx, projectTasks);
  const taskCodeMap = new Map<string, string>(
    projectTasks.map((t) => [t.id, t.code])
  );

  return {
    project: serializeProject(project),
    tasks: taskDtos,
    agents: allAgents.map(serializeAgent),
    recentEvents: events.map((e) => serializeTaskEvent(e, taskCodeMap)),
  };
}
