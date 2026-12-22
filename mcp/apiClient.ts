import type {
  AgentDTO,
  AgentStatus,
  ApiErrorResponse,
  BoardSnapshotDTO,
  TaskDTO,
  TaskEventDTO,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "../src/types/kanban";

export interface AgentHeaderContext {
  agentId?: string;
  agentName?: string;
  agentRole?: string;
}

export interface CreatePlanTaskPayload {
  tempId?: string;
  title: string;
  description?: string;
  type?: TaskType;
  status?: TaskStatus;
  priority?: TaskPriority;
  requiresHumanReview?: boolean;
  acceptanceCriteria: string[];
  targetFiles?: string[];
  dependsOnTempIds?: string[];
  dependsOnCodes?: string[];
  dependsOnTaskIds?: string[];
  handoffNotes?: string;
}

export interface CreateWorkPlanRequest {
  projectId?: string;
  tasks: CreatePlanTaskPayload[];
}

export interface CreateWorkPlanResponse {
  tasks: TaskDTO[];
  count: number;
}

export interface RegisterAgentRequest {
  id: string;
  name: string;
  role?: string;
  status?: AgentStatus;
}

export interface RegisterAgentResponse {
  agent: AgentDTO;
}

export interface ClaimTaskRequest {
  agentId: string;
  agentName?: string;
  agentRole?: string;
  projectId?: string;
  projectSlug?: string;
  preferredTypes?: TaskType[];
}

export interface SkippedCollisionInfo {
  taskId: string;
  code: string;
  conflictingFiles: string[];
  conflictingTaskCodes: string[];
}

export interface ClaimTaskResponse {
  claimed: boolean;
  task: TaskDTO | null;
  agent: AgentDTO;
  reason?: "NO_ELIGIBLE_TASKS" | "ALL_READY_TASKS_COLLIDE";
  skippedDueToCollision: SkippedCollisionInfo[];
}

export interface ReportTaskProgressRequest {
  criterionId?: string;
  criterionIndex?: number;
  done?: boolean;
  criteriaUpdates?: Array<{
    id?: string;
    index?: number;
    done: boolean;
  }>;
  filesTouched?: string[];
  logNote?: string;
  handoffNote?: string;
}

export interface ReportTaskProgressResponse {
  task: TaskDTO;
  progress: {
    completed: number;
    total: number;
  };
}

export interface UpdateTaskRequest {
  title?: string;
  description?: string;
  type?: TaskType;
  status?: TaskStatus;
  priority?: TaskPriority;
  position?: number;
  assignedAgentId?: string | null;
  requiresHumanReview?: boolean;
  targetFiles?: string[];
  filesTouched?: string[];
  blockerQuestion?: string | null;
  humanAnswer?: string | null;
  handoffNotes?: string | null;
  completionSummary?: string | null;
  dependsOnTaskIds?: string[];
  reviewAction?: "approve" | "reject";
  reviewFeedback?: string;
}

export interface UpdateTaskResponse {
  task: TaskDTO;
}

export interface GetTaskResponse {
  task: TaskDTO;
  events: TaskEventDTO[];
}

export interface ResolveBlockRequest {
  humanAnswer: string;
  targetStatus?: "ready" | "in_progress";
  handoffNote?: string;
}

export class KanbanApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly llmHint?: string;
  readonly issues?: Array<{ path: string; message: string }>;
  readonly details?: Record<string, unknown>;
  readonly rawBody?: unknown;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    llmHint?: string;
    issues?: Array<{ path: string; message: string }>;
    details?: Record<string, unknown>;
    rawBody?: unknown;
  }) {
    super(params.message);
    this.name = "KanbanApiError";
    this.status = params.status;
    this.code = params.code;
    this.llmHint = params.llmHint;
    this.issues = params.issues;
    this.details = params.details;
    this.rawBody = params.rawBody;
  }

  formatForLlm(): string {
    const lines: string[] = [
      `Kanban API Error (HTTP ${this.status})`,
      `Code: ${this.code}`,
      `Error: ${this.message}`,
    ];

    if (this.llmHint) {
      lines.push(`Actionable Hint: ${this.llmHint}`);
    }

    if (this.issues && this.issues.length > 0) {
      const formattedIssues = this.issues
        .map((issue) => `  - ${issue.path}: ${issue.message}`)
        .join("\n");
      lines.push(`Validation Issues:\n${formattedIssues}`);
    }

    if (this.details && Object.keys(this.details).length > 0) {
      lines.push(`Details: ${JSON.stringify(this.details, null, 2)}`);
    }

    return lines.join("\n");
  }
}

export class KanbanApiClient {
  readonly baseUrl: string;

  constructor(baseUrl?: string) {
    const resolved =
      baseUrl ?? process.env.KANBAN_API_URL ?? "http://localhost:3000";
    this.baseUrl = resolved.replace(/\/+$/, "");
  }

  private buildHeaders(agent?: AgentHeaderContext): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-actor-type": "agent",
    };

    if (agent?.agentId) {
      headers["x-agent-id"] = agent.agentId;
    }
    if (agent?.agentName) {
      headers["x-agent-name"] = agent.agentName;
    }
    if (agent?.agentRole) {
      headers["x-agent-role"] = agent.agentRole;
    }

    return headers;
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    options?: {
      body?: unknown;
      agent?: AgentHeaderContext;
      query?: Record<string, string | number | undefined>;
    }
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== "") {
          url.searchParams.set(key, String(value));
        }
      }
    }

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers: this.buildHeaders(options?.agent),
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      const causeMsg = err instanceof Error ? err.message : String(err);
      throw new KanbanApiError({
        status: 0,
        code: "NETWORK_UNREACHABLE",
        message: `Could not reach Kanban API at ${this.baseUrl}: ${causeMsg}`,
        llmHint:
          "Ensure the Agent Kanban Next.js server is running (pnpm dev) and KANBAN_API_URL is configured correctly.",
      });
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (!response.ok) {
      const errObj =
        parsed && typeof parsed === "object"
          ? (parsed as Partial<ApiErrorResponse>)
          : undefined;

      throw new KanbanApiError({
        status: response.status,
        code: errObj?.code ?? `HTTP_${response.status}`,
        message:
          errObj?.error ??
          (typeof parsed === "string" && parsed.trim()
            ? parsed
            : `Request failed with status ${response.status}`),
        llmHint: errObj?.llmHint,
        issues: errObj?.issues,
        details: errObj?.details,
        rawBody: parsed,
      });
    }

    return parsed as T;
  }

  async registerAgent(
    input: RegisterAgentRequest,
    agent?: AgentHeaderContext
  ): Promise<RegisterAgentResponse> {
    return this.request<RegisterAgentResponse>("POST", "/api/agents", {
      body: input,
      agent: agent ?? {
        agentId: input.id,
        agentName: input.name,
        agentRole: input.role,
      },
    });
  }

  async getBoard(
    params?: { projectId?: string; projectSlug?: string; eventLimit?: number },
    agent?: AgentHeaderContext
  ): Promise<BoardSnapshotDTO> {
    return this.request<BoardSnapshotDTO>("GET", "/api/board", {
      query: {
        projectId: params?.projectId,
        projectSlug: params?.projectSlug,
        eventLimit: params?.eventLimit,
      },
      agent,
    });
  }

  async createWorkPlan(
    input: CreateWorkPlanRequest,
    agent?: AgentHeaderContext
  ): Promise<CreateWorkPlanResponse> {
    return this.request<CreateWorkPlanResponse>("POST", "/api/tasks", {
      body: input,
      agent,
    });
  }

  async claimNextTask(
    input: ClaimTaskRequest,
    agent?: AgentHeaderContext
  ): Promise<ClaimTaskResponse> {
    return this.request<ClaimTaskResponse>("POST", "/api/agents/claim", {
      body: input,
      agent: {
        agentId: agent?.agentId ?? input.agentId,
        agentName: agent?.agentName ?? input.agentName,
        agentRole: agent?.agentRole ?? input.agentRole,
      },
    });
  }

  async getTask(
    taskId: string,
    agent?: AgentHeaderContext
  ): Promise<GetTaskResponse> {
    return this.request<GetTaskResponse>(
      "GET",
      `/api/tasks/${encodeURIComponent(taskId)}`,
      { agent }
    );
  }

  async reportTaskProgress(
    taskId: string,
    input: ReportTaskProgressRequest,
    agent?: AgentHeaderContext
  ): Promise<ReportTaskProgressResponse> {
    return this.request<ReportTaskProgressResponse>(
      "PATCH",
      `/api/tasks/${encodeURIComponent(taskId)}/progress`,
      {
        body: input,
        agent,
      }
    );
  }

  async updateTask(
    taskId: string,
    input: UpdateTaskRequest,
    agent?: AgentHeaderContext
  ): Promise<UpdateTaskResponse> {
    return this.request<UpdateTaskResponse>(
      "PATCH",
      `/api/tasks/${encodeURIComponent(taskId)}`,
      {
        body: input,
        agent,
      }
    );
  }

  async resolveBlock(
    taskId: string,
    input: ResolveBlockRequest,
    agent?: AgentHeaderContext
  ): Promise<UpdateTaskResponse> {
    return this.request<UpdateTaskResponse>(
      "POST",
      `/api/tasks/${encodeURIComponent(taskId)}/resolve-block`,
      {
        body: input,
        agent,
      }
    );
  }
}

export const defaultApiClient = new KanbanApiClient();
