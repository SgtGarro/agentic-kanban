export const TASK_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "blocked",
  "review",
  "done",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ["critical", "high", "medium", "low"] as const;

export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_TYPES = [
  "feature",
  "bug",
  "refactor",
  "chore",
  "research",
  "test",
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const AGENT_STATUSES = ["idle", "working", "offline"] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

export type ActorType = "human" | "agent";

export interface AcceptanceCriterion {
  id: string;
  label: string;
  done: boolean;
}

export interface ProjectDTO {
  id: string;
  name: string;
  slug: string;
  repoPath: string | null;
  wipLimitPerAgent: number;
  createdAt: string;
}

export interface AgentDTO {
  id: string;
  name: string;
  role: string;
  status: AgentStatus;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
  createdAt: string;
}

export interface TaskDTO {
  id: string;
  projectId: string;
  code: string;
  title: string;
  description: string;
  type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  position: number;
  assignedAgentId: string | null;
  requiresHumanReview: boolean;
  acceptanceCriteria: AcceptanceCriterion[];
  targetFiles: string[];
  filesTouched: string[];
  blockerQuestion: string | null;
  humanAnswer: string | null;
  handoffNotes: string | null;
  completionSummary: string | null;
  dependsOnTaskIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TaskEventDTO {
  id: string;
  projectId: string;
  taskId: string | null;
  taskCode?: string | null;
  actorType: ActorType;
  actorId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface BoardSnapshotDTO {
  project: ProjectDTO;
  tasks: TaskDTO[];
  agents: AgentDTO[];
  recentEvents: TaskEventDTO[];
}

export type BoardSSEEventType =
  | "connected"
  | "project:created"
  | "task:created"
  | "tasks:batch_created"
  | "task:updated"
  | "task:deleted"
  | "task:claimed"
  | "task:progress"
  | "task:blocked"
  | "task:block_resolved"
  | "task:reviewed"
  | "agent:registered"
  | "agent:heartbeat"
  | "agent:released"
  | "board:updated";

export interface BoardSSEEvent {
  id: string;
  type: BoardSSEEventType;
  projectId?: string;
  taskId?: string;
  agentId?: string;
  event?: TaskEventDTO;
  data?: Record<string, unknown>;
  timestamp: string;
}

export interface ApiErrorResponse {
  error: string;
  code: string;
  llmHint?: string;
  issues?: Array<{ path: string; message: string }>;
  details?: Record<string, unknown>;
}
