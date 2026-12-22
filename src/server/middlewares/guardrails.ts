import { and, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { projects, tasks, type TaskRow } from "@/db/schema";
import { normalizeFilePath } from "@/lib/utils";
import { AppError } from "@/server/errors";
import type {
  AcceptanceCriterion,
  ActorType,
  TaskStatus,
} from "@/types/kanban";

export interface WipGuardParams {
  projectId: string;
  agentId: string;
  excludeTaskId?: string;
  actorType: ActorType;
  force?: boolean;
}

export async function wipLimitGuard(
  dbOrTx: DbOrTx,
  params: WipGuardParams
): Promise<void> {
  if (params.actorType === "human" && params.force) {
    return;
  }

  const [project] = await dbOrTx
    .select({
      id: projects.id,
      wipLimitPerAgent: projects.wipLimitPerAgent,
    })
    .from(projects)
    .where(eq(projects.id, params.projectId))
    .limit(1);

  if (!project) {
    throw new AppError({
      status: 404,
      code: "PROJECT_NOT_FOUND",
      message: `Project ${params.projectId} not found.`,
    });
  }

  const conditions = [
    eq(tasks.projectId, params.projectId),
    eq(tasks.status, "in_progress"),
    eq(tasks.assignedAgentId, params.agentId),
  ];

  if (params.excludeTaskId) {
    conditions.push(ne(tasks.id, params.excludeTaskId));
  }

  const activeTasks = await dbOrTx
    .select({ id: tasks.id, code: tasks.code, title: tasks.title })
    .from(tasks)
    .where(and(...conditions));

  if (activeTasks.length >= project.wipLimitPerAgent) {
    const activeCodes = activeTasks.map((t) => t.code).join(", ");
    throw new AppError({
      status: 409,
      code: "WIP_LIMIT_EXCEEDED",
      message: `Agent '${params.agentId}' already has ${activeTasks.length} task(s) in_progress (limit: ${project.wipLimitPerAgent}): ${activeCodes}.`,
      llmHint:
        "Finish, submit for review, or block your current in_progress task before claiming or starting another task.",
      details: {
        agentId: params.agentId,
        wipLimitPerAgent: project.wipLimitPerAgent,
        activeTasks,
      },
    });
  }
}

export interface FileCollisionResult {
  hasCollision: boolean;
  conflictingFiles: string[];
  conflictingTasks: Array<{
    taskId: string;
    code: string;
    assignedAgentId: string | null;
    files: string[];
  }>;
}

export async function detectFileCollisions(
  dbOrTx: DbOrTx,
  params: {
    projectId: string;
    targetFiles: string[];
    excludeTaskId?: string;
    agentId?: string | null;
  }
): Promise<FileCollisionResult> {
  const normalizedTargetMap = new Map<string, string>();
  for (const file of params.targetFiles) {
    const norm = normalizeFilePath(file);
    if (norm) normalizedTargetMap.set(norm, file);
  }

  if (normalizedTargetMap.size === 0) {
    return {
      hasCollision: false,
      conflictingFiles: [],
      conflictingTasks: [],
    };
  }

  const conditions = [
    eq(tasks.projectId, params.projectId),
    eq(tasks.status, "in_progress"),
  ];

  if (params.excludeTaskId) {
    conditions.push(ne(tasks.id, params.excludeTaskId));
  }

  const activeTasks = await dbOrTx
    .select({
      id: tasks.id,
      code: tasks.code,
      assignedAgentId: tasks.assignedAgentId,
      targetFiles: tasks.targetFiles,
      filesTouched: tasks.filesTouched,
    })
    .from(tasks)
    .where(and(...conditions));

  const conflictingFilesSet = new Set<string>();
  const conflictingTasks: FileCollisionResult["conflictingTasks"] = [];

  for (const active of activeTasks) {
    if (
      params.agentId &&
      active.assignedAgentId &&
      active.assignedAgentId === params.agentId
    ) {
      continue;
    }

    const activeFiles = [
      ...(active.targetFiles ?? []),
      ...(active.filesTouched ?? []),
    ];
    const matchedFiles: string[] = [];

    for (const activeFile of activeFiles) {
      const norm = normalizeFilePath(activeFile);
      if (norm && normalizedTargetMap.has(norm)) {
        const original = normalizedTargetMap.get(norm)!;
        conflictingFilesSet.add(original);
        if (!matchedFiles.includes(original)) {
          matchedFiles.push(original);
        }
      }
    }

    if (matchedFiles.length > 0) {
      conflictingTasks.push({
        taskId: active.id,
        code: active.code,
        assignedAgentId: active.assignedAgentId,
        files: matchedFiles,
      });
    }
  }

  const conflictingFiles = Array.from(conflictingFilesSet);
  return {
    hasCollision: conflictingFiles.length > 0,
    conflictingFiles,
    conflictingTasks,
  };
}

export async function fileCollisionGuard(
  dbOrTx: DbOrTx,
  params: {
    projectId: string;
    targetFiles: string[];
    excludeTaskId?: string;
    agentId?: string | null;
    actorType: ActorType;
    force?: boolean;
  }
): Promise<void> {
  if (params.actorType === "human" && params.force) {
    return;
  }

  const result = await detectFileCollisions(dbOrTx, params);
  if (result.hasCollision) {
    const taskList = result.conflictingTasks
      .map((t) => `${t.code} (${t.assignedAgentId ?? "unassigned"})`)
      .join(", ");
    throw new AppError({
      status: 409,
      code: "FILE_COLLISION",
      message: `File collision detected on [${result.conflictingFiles.join(", ")}] with active in_progress task(s): ${taskList}.`,
      llmHint:
        "Another agent is currently editing one or more of the same targetFiles. Claim a different task or wait until the conflicting task leaves in_progress.",
      details: {
        conflictingFiles: result.conflictingFiles,
        conflictingTasks: result.conflictingTasks,
      },
    });
  }
}

export function stateTransitionGuard(params: {
  currentTask: Pick<TaskRow, "status" | "blockerQuestion">;
  nextStatus?: TaskStatus;
  blockerQuestion?: string | null;
}): void {
  const effectiveStatus = params.nextStatus ?? params.currentTask.status;

  if (effectiveStatus === "blocked") {
    const effectiveQuestion =
      params.blockerQuestion !== undefined
        ? params.blockerQuestion
        : params.currentTask.blockerQuestion;

    if (!effectiveQuestion || effectiveQuestion.trim().length === 0) {
      throw new AppError({
        status: 422,
        code: "BLOCKER_QUESTION_REQUIRED",
        message: "Moving a task to 'blocked' requires a non-empty blockerQuestion.",
        llmHint:
          "Provide a specific, actionable 'blockerQuestion' explaining what human decision or external input is needed.",
      });
    }
  }
}

export function dodGuard(params: {
  currentTask: Pick<
    TaskRow,
    "requiresHumanReview" | "acceptanceCriteria" | "completionSummary"
  >;
  nextStatus?: TaskStatus;
  nextAcceptanceCriteria?: AcceptanceCriterion[];
  nextCompletionSummary?: string | null;
  actorType: ActorType;
}): void {
  if (!params.nextStatus) return;

  const isClosingStatus =
    params.nextStatus === "review" || params.nextStatus === "done";

  if (!isClosingStatus) return;

  if (params.actorType === "agent") {
    const criteria =
      params.nextAcceptanceCriteria ?? params.currentTask.acceptanceCriteria ?? [];
    const incompleteCriteria = criteria.filter((c) => !c.done);

    if (incompleteCriteria.length > 0) {
      throw new AppError({
        status: 409,
        code: "DOD_INCOMPLETE_CRITERIA",
        message: `Cannot move task to '${params.nextStatus}': ${incompleteCriteria.length} acceptance criteria are not completed.`,
        llmHint:
          "Mark all acceptanceCriteria as done via PATCH /api/tasks/:id/progress (or include them completed) before submitting for review or completing.",
        details: {
          incompleteCriteria: incompleteCriteria.map((c) => ({
            id: c.id,
            label: c.label,
          })),
        },
      });
    }

    const summary =
      params.nextCompletionSummary !== undefined
        ? params.nextCompletionSummary
        : params.currentTask.completionSummary;

    if (!summary || summary.trim().length === 0) {
      throw new AppError({
        status: 409,
        code: "DOD_MISSING_SUMMARY",
        message: `Cannot move task to '${params.nextStatus}': completionSummary is required.`,
        llmHint:
          "Provide a concise 'completionSummary' describing what was implemented and verified before moving to review or done.",
      });
    }

    if (params.nextStatus === "done" && params.currentTask.requiresHumanReview) {
      throw new AppError({
        status: 409,
        code: "HUMAN_REVIEW_REQUIRED",
        message:
          "This task requires human review before moving to 'done'. Submit it to 'review' instead.",
        llmHint:
          "Call PATCH /api/tasks/:id with status='review' and completionSummary; a human reviewer will approve it to 'done'.",
      });
    }
  }
}
