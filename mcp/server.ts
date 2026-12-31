import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  type TaskDTO,
  type TaskStatus,
} from "../src/types/kanban";
import {
  KanbanApiClient,
  KanbanApiError,
  type AgentHeaderContext,
} from "./apiClient";

const taskStatusEnum = z.enum(TASK_STATUSES);
const taskPriorityEnum = z.enum(TASK_PRIORITIES);
const taskTypeEnum = z.enum(TASK_TYPES);

function textResult(payload: unknown, isError = false) {
  const text =
    typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    isError,
    content: [{ type: "text" as const, text }],
  };
}

function formatErrorResult(err: unknown) {
  if (err instanceof KanbanApiError) {
    return textResult(err.formatForLlm(), true);
  }
  const message = err instanceof Error ? err.message : String(err);
  return textResult(`Unexpected MCP error: ${message}`, true);
}

function summarizeTaskCompact(task: TaskDTO) {
  const doneCount = task.acceptanceCriteria.filter((c) => c.done).length;
  const totalCount = task.acceptanceCriteria.length;
  return {
    id: task.id,
    code: task.code,
    title: task.title,
    type: task.type,
    status: task.status,
    priority: task.priority,
    assignedAgentId: task.assignedAgentId,
    requiresHumanReview: task.requiresHumanReview,
    criteriaProgress: `${doneCount}/${totalCount}`,
    targetFiles: task.targetFiles,
    dependsOnTaskIds: task.dependsOnTaskIds,
    ...(task.blockerQuestion ? { blockerQuestion: task.blockerQuestion } : {}),
    ...(task.humanAnswer ? { humanAnswer: task.humanAnswer } : {}),
  };
}

export function createKanbanMcpServer(client = new KanbanApiClient()) {
  const knownAgents = new Map<string, { name?: string; role?: string }>();

  const getAgentHeaders = (
    agentId?: string,
    agentName?: string,
    agentRole?: string
  ): AgentHeaderContext | undefined => {
    if (!agentId) return undefined;
    const cached = knownAgents.get(agentId);
    const merged = {
      name: agentName ?? cached?.name,
      role: agentRole ?? cached?.role,
    };
    if (merged.name || merged.role) {
      knownAgents.set(agentId, merged);
    }
    return {
      agentId,
      agentName: merged.name,
      agentRole: merged.role,
    };
  };

  const server = new McpServer(
    {
      name: "agent-kanban",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // 1. register_agent
  server.registerTool(
    "register_agent",
    {
      title: "Register Agent",
      description:
        "Register or heartbeat an AI agent on the Agent Kanban board so humans and peer agents can see its role, live status, and active task.",
      inputSchema: {
        agentId: z
          .string()
          .min(1)
          .describe(
            "Unique stable identifier for this agent (e.g. 'claude-coder-1', 'neon-architect'). Letters, numbers, dots, underscores, or hyphens only."
          ),
        name: z
          .string()
          .min(1)
          .describe("Human-readable display name for this agent."),
        role: z
          .string()
          .min(1)
          .default("developer")
          .describe(
            "Role specialization (e.g. 'architect', 'developer', 'reviewer', 'qa')."
          ),
      },
    },
    async ({ agentId, name, role }) => {
      try {
        knownAgents.set(agentId, { name, role });
        const result = await client.registerAgent(
          { id: agentId, name, role },
          getAgentHeaders(agentId, name, role)
        );
        return textResult({
          message: `Agent '${result.agent.name}' (${result.agent.id}) registered as '${result.agent.role}'.`,
          agent: result.agent,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 2. get_project_board
  server.registerTool(
    "get_project_board",
    {
      title: "Get Project Board",
      description:
        "Inspect the current state of the Kanban board: column counts, active agents, blocked tasks needing human input, in-progress tasks (with file locks), and ready tasks available to claim.",
      inputSchema: {
        projectId: z
          .string()
          .uuid()
          .optional()
          .describe("Optional project UUID. Defaults to the primary workspace project."),
        projectSlug: z
          .string()
          .min(1)
          .optional()
          .describe("Optional project slug (e.g. 'core-platform')."),
      },
    },
    async ({ projectId, projectSlug }) => {
      try {
        const snapshot = await client.getBoard({ projectId, projectSlug });
        const countsByColumn: Record<TaskStatus, number> = {
          backlog: 0,
          ready: 0,
          in_progress: 0,
          blocked: 0,
          review: 0,
          done: 0,
        };

        for (const task of snapshot.tasks) {
          countsByColumn[task.status] = (countsByColumn[task.status] ?? 0) + 1;
        }

        const taskCodeById = new Map(snapshot.tasks.map((t) => [t.id, t.code]));

        const summary = {
          project: {
            id: snapshot.project.id,
            name: snapshot.project.name,
            slug: snapshot.project.slug,
            wipLimitPerAgent: snapshot.project.wipLimitPerAgent,
          },
          countsByColumn,
          totalTasks: snapshot.tasks.length,
          activeAgents: snapshot.agents.map((a) => ({
            id: a.id,
            name: a.name,
            role: a.role,
            status: a.status,
            currentTaskId: a.currentTaskId,
            currentTaskCode: a.currentTaskId
              ? taskCodeById.get(a.currentTaskId) ?? null
              : null,
            lastHeartbeatAt: a.lastHeartbeatAt,
          })),
          inProgressTasks: snapshot.tasks
            .filter((t) => t.status === "in_progress")
            .map(summarizeTaskCompact),
          blockedTasks: snapshot.tasks
            .filter((t) => t.status === "blocked")
            .map(summarizeTaskCompact),
          readyTasks: snapshot.tasks
            .filter((t) => t.status === "ready")
            .map(summarizeTaskCompact),
          reviewTasks: snapshot.tasks
            .filter((t) => t.status === "review")
            .map(summarizeTaskCompact),
        };

        return textResult(summary);
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 3. create_work_plan
  server.registerTool(
    "create_work_plan",
    {
      title: "Create Work Plan",
      description:
        "Create a batch of structured tasks with acceptance criteria, targetFiles (for file-collision prevention), and inter-task dependencies using tempId or existing task codes (CU-01).",
      inputSchema: {
        agentId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional agentId of the planner creating this work plan."),
        projectId: z
          .string()
          .uuid()
          .optional()
          .describe("Optional target project UUID. Defaults to the primary project."),
        tasks: z
          .array(
            z.object({
              tempId: z
                .string()
                .min(1)
                .optional()
                .describe(
                  "Temporary local identifier referenced by other tasks in this batch via dependsOnTempIds."
                ),
              title: z.string().min(1).describe("Clear, concise task title."),
              description: z
                .string()
                .optional()
                .describe("Detailed technical context and implementation notes."),
              type: taskTypeEnum.optional().default("feature"),
              status: taskStatusEnum
                .optional()
                .default("ready")
                .describe(
                  "Initial column ('backlog' or 'ready' recommended). Tasks created in 'ready' MUST have at least one acceptanceCriterion."
                ),
              priority: taskPriorityEnum.optional().default("medium"),
              requiresHumanReview: z
                .boolean()
                .optional()
                .default(false)
                .describe(
                  "If true, agents cannot mark this task 'done' directly and must submit it to 'review' for human approval."
                ),
              acceptanceCriteria: z
                .array(z.string().min(1))
                .describe(
                  "List of concrete, verifiable acceptance criteria strings."
                ),
              targetFiles: z
                .array(z.string().min(1))
                .optional()
                .describe(
                  "Repository file paths this task will edit; prevents parallel agents from colliding on the same files."
                ),
              dependsOnTempIds: z
                .array(z.string().min(1))
                .optional()
                .describe(
                  "tempIds of tasks in this same batch that must be 'done' before this task can be claimed."
                ),
              dependsOnCodes: z
                .array(z.string().min(1))
                .optional()
                .describe(
                  "Existing task codes (e.g. ['KAN-1']) that must be 'done' before this task can be claimed."
                ),
              dependsOnTaskIds: z
                .array(z.string().uuid())
                .optional()
                .describe(
                  "Existing task UUIDs in this project that must be 'done' before this task can be claimed."
                ),
            })
          )
          .min(1)
          .describe("Array of tasks to create atomically."),
      },
    },
    async ({ agentId, projectId, tasks }) => {
      try {
        const result = await client.createWorkPlan(
          { projectId, tasks },
          getAgentHeaders(agentId)
        );
        return textResult({
          message: `Created ${result.count} task(s): ${result.tasks
            .map((t) => `${t.code} (${t.status})`)
            .join(", ")}.`,
          count: result.count,
          tasks: result.tasks.map((t) => ({
            id: t.id,
            code: t.code,
            title: t.title,
            status: t.status,
            priority: t.priority,
            requiresHumanReview: t.requiresHumanReview,
            acceptanceCriteria: t.acceptanceCriteria,
            targetFiles: t.targetFiles,
            dependsOnTaskIds: t.dependsOnTaskIds,
          })),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 4. claim_next_task
  server.registerTool(
    "claim_next_task",
    {
      title: "Claim Next Task",
      description:
        "Atomically claim the highest-priority eligible 'ready' task whose dependencies are all 'done' and whose targetFiles do not collide with any other agent's in_progress task (CU-02). Enforces per-agent WIP limits.",
      inputSchema: {
        agentId: z
          .string()
          .min(1)
          .describe("Unique identifier of the agent claiming a task."),
        agentName: z
          .string()
          .min(1)
          .optional()
          .describe("Optional display name for auto-registration/update."),
        agentRole: z
          .string()
          .min(1)
          .optional()
          .describe("Optional role for auto-registration/update."),
        projectId: z.string().uuid().optional(),
        projectSlug: z.string().min(1).optional(),
        preferredTypes: z
          .array(taskTypeEnum)
          .optional()
          .describe("Optional filter restricting claims to specific task types."),
      },
    },
    async ({
      agentId,
      agentName,
      agentRole,
      projectId,
      projectSlug,
      preferredTypes,
    }) => {
      try {
        const result = await client.claimNextTask(
          {
            agentId,
            agentName,
            agentRole,
            projectId,
            projectSlug,
            preferredTypes,
          },
          getAgentHeaders(agentId, agentName, agentRole)
        );

        if (!result.claimed || !result.task) {
          return textResult({
            claimed: false,
            reason: result.reason ?? "NO_ELIGIBLE_TASKS",
            message:
              result.reason === "ALL_READY_TASKS_COLLIDE"
                ? "All ready tasks currently collide on targetFiles with other in_progress tasks. Wait or create non-overlapping work."
                : "No eligible ready tasks available (remaining tasks may be waiting on dependencies or in backlog).",
            skippedDueToCollision: result.skippedDueToCollision,
            agent: result.agent,
          });
        }

        const task = result.task;
        return textResult({
          claimed: true,
          message: task.humanAnswer
            ? `Claimed ${task.code}: "${task.title}". IMPORTANT: This task was previously blocked and includes a humanAnswer—read it carefully before proceeding.`
            : `Claimed ${task.code}: "${task.title}".`,
          task: {
            id: task.id,
            code: task.code,
            title: task.title,
            description: task.description,
            type: task.type,
            status: task.status,
            priority: task.priority,
            requiresHumanReview: task.requiresHumanReview,
            acceptanceCriteria: task.acceptanceCriteria,
            targetFiles: task.targetFiles,
            filesTouched: task.filesTouched,
            handoffNotes: task.handoffNotes,
            humanAnswer: task.humanAnswer,
            dependsOnTaskIds: task.dependsOnTaskIds,
          },
          skippedDueToCollision: result.skippedDueToCollision,
          agent: result.agent,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 5. report_task_progress
  server.registerTool(
    "report_task_progress",
    {
      title: "Report Task Progress",
      description:
        "Report live progress on an in_progress task: check off acceptance criteria (by criterionId or 0-based criterionIndex), record filesTouched, and append log/handoff notes (CU-03). Also updates the agent heartbeat.",
      inputSchema: {
        agentId: z.string().min(1).describe("ID of the agent reporting progress."),
        taskId: z.string().uuid().describe("UUID of the task being updated."),
        criterionId: z
          .string()
          .min(1)
          .optional()
          .describe("Exact acceptance criterion ID (e.g. 'ac_1a2b3c4d') to update."),
        criterionIndex: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("0-based index of the acceptance criterion to update."),
        done: z
          .boolean()
          .optional()
          .default(true)
          .describe("Completion state for the specified criterion (defaults to true)."),
        criteriaUpdates: z
          .array(
            z.object({
              id: z.string().min(1).optional(),
              index: z.number().int().min(0).optional(),
              done: z.boolean(),
            })
          )
          .optional()
          .describe(
            "Batch update multiple acceptance criteria in a single call by id or 0-based index."
          ),
        filesTouched: z
          .array(z.string().min(1))
          .optional()
          .describe("File paths modified while working on this task."),
        logNote: z
          .string()
          .min(1)
          .optional()
          .describe("Concise live progress log visible in the activity stream."),
        handoffNote: z
          .string()
          .min(1)
          .optional()
          .describe("Persistent handoff note appended to the task."),
      },
    },
    async ({
      agentId,
      taskId,
      criterionId,
      criterionIndex,
      done,
      criteriaUpdates,
      filesTouched,
      logNote,
      handoffNote,
    }) => {
      try {
        const result = await client.reportTaskProgress(
          taskId,
          {
            criterionId,
            criterionIndex,
            done,
            criteriaUpdates,
            filesTouched,
            logNote,
            handoffNote,
          },
          getAgentHeaders(agentId)
        );

        const allDone =
          result.progress.total > 0 &&
          result.progress.completed === result.progress.total;

        return textResult({
          message: `Updated ${result.task.code}: ${result.progress.completed}/${result.progress.total} acceptance criteria completed.${
            allDone
              ? " All acceptance criteria are complete; call finish_task with a completionSummary."
              : ""
          }`,
          progress: result.progress,
          acceptanceCriteria: result.task.acceptanceCriteria,
          filesTouched: result.task.filesTouched,
          handoffNotes: result.task.handoffNotes,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 6. request_human_help
  server.registerTool(
    "request_human_help",
    {
      title: "Request Human Help (Block Task)",
      description:
        "Move a task to 'blocked' with a clear, actionable blockerQuestion for a human reviewer (CU-04). Releases the agent's WIP slot so the agent can claim another task while waiting.",
      inputSchema: {
        agentId: z.string().min(1).describe("ID of the agent requesting help."),
        taskId: z.string().uuid().describe("UUID of the blocked task."),
        blockerQuestion: z
          .string()
          .min(1)
          .describe(
            "Specific question or decision needed from a human to unblock this task."
          ),
        handoffNote: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional context about partial work completed so far before blocking."
          ),
      },
    },
    async ({ agentId, taskId, blockerQuestion, handoffNote }) => {
      try {
        const headers = getAgentHeaders(agentId);
        let mergedHandoffNotes: string | undefined;

        if (handoffNote?.trim()) {
          const stamped = `[${agentId}] ${handoffNote.trim()}`;
          try {
            const current = await client.getTask(taskId, headers);
            const existing = current.task.handoffNotes?.trim();
            mergedHandoffNotes = existing ? `${existing}\n${stamped}` : stamped;
          } catch {
            mergedHandoffNotes = stamped;
          }
        }

        const result = await client.updateTask(
          taskId,
          {
            status: "blocked",
            blockerQuestion,
            ...(mergedHandoffNotes !== undefined
              ? { handoffNotes: mergedHandoffNotes }
              : {}),
          },
          headers
        );

        return textResult({
          message: `Task ${result.task.code} moved to 'blocked'. A human has been notified of your question, and your WIP slot is now free to claim another task.`,
          task: summarizeTaskCompact(result.task),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  // 7. finish_task
  server.registerTool(
    "finish_task",
    {
      title: "Finish Task",
      description:
        "Complete a task after all acceptance criteria are checked off (CU-05). If submitForReview is true, or if the task has requiresHumanReview=true, automatically submits to 'review' for human approval instead of 'done'.",
      inputSchema: {
        agentId: z.string().min(1).describe("ID of the agent completing the task."),
        taskId: z.string().uuid().describe("UUID of the task to finish."),
        completionSummary: z
          .string()
          .min(1)
          .describe(
            "Concise summary of what was implemented, changed, and verified."
          ),
        submitForReview: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Set true to explicitly submit the task to 'review' even if requiresHumanReview is false."
          ),
      },
    },
    async ({ agentId, taskId, completionSummary, submitForReview }) => {
      try {
        const headers = getAgentHeaders(agentId);

        if (submitForReview) {
          const reviewed = await client.updateTask(
            taskId,
            {
              status: "review",
              completionSummary,
            },
            headers
          );
          return textResult({
            status: reviewed.task.status,
            awaitingHumanApproval: true,
            message: `Task ${reviewed.task.code} submitted for human review.`,
            task: summarizeTaskCompact(reviewed.task),
          });
        }

        try {
          const completed = await client.updateTask(
            taskId,
            {
              status: "done",
              completionSummary,
            },
            headers
          );
          return textResult({
            status: completed.task.status,
            awaitingHumanApproval: false,
            message: `Task ${completed.task.code} marked as 'done'. Any dependent tasks are now unblocked.`,
            task: summarizeTaskCompact(completed.task),
          });
        } catch (err) {
          if (
            err instanceof KanbanApiError &&
            err.code === "HUMAN_REVIEW_REQUIRED"
          ) {
            const reviewed = await client.updateTask(
              taskId,
              {
                status: "review",
                completionSummary,
              },
              headers
            );
            return textResult({
              status: reviewed.task.status,
              awaitingHumanApproval: true,
              autoRoutedToReview: true,
              message: `Task ${reviewed.task.code} requires human review before moving to 'done'. It has been automatically submitted to 'review' and is pending human approval.`,
              task: summarizeTaskCompact(reviewed.task),
            });
          }
          throw err;
        }
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  return server;
}

async function main() {
  const client = new KanbanApiClient();
  const server = createKanbanMcpServer(client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[agent-kanban-mcp] MCP stdio server ready (API: ${client.baseUrl})`
  );
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (
      path.resolve(entry).toLowerCase() ===
      path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main().catch((err) => {
    console.error("[agent-kanban-mcp] Fatal startup error:", err);
    process.exit(1);
  });
}
