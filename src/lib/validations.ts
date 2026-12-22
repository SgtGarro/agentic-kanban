import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AGENT_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  type AcceptanceCriterion,
} from "@/types/kanban";

export const taskStatusSchema = z.enum(TASK_STATUSES);
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);
export const taskTypeSchema = z.enum(TASK_TYPES);
export const agentStatusSchema = z.enum(AGENT_STATUSES);

export const acceptanceCriterionObjectSchema = z.object({
  id: z.string().min(1).optional(),
  label: z.string().trim().min(1, "Criterion label cannot be empty"),
  done: z.boolean().optional().default(false),
});

export const acceptanceCriterionInputSchema = z
  .union([
    z.string().trim().min(1, "Criterion label cannot be empty"),
    acceptanceCriterionObjectSchema,
  ])
  .transform((item): AcceptanceCriterion => {
    if (typeof item === "string") {
      return {
        id: `ac_${randomUUID().slice(0, 8)}`,
        label: item,
        done: false,
      };
    }
    return {
      id: item.id ?? `ac_${randomUUID().slice(0, 8)}`,
      label: item.label,
      done: item.done ?? false,
    };
  });

export const createProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required").max(120),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens only")
    .optional(),
  repoPath: z.string().trim().max(500).nullable().optional(),
  wipLimitPerAgent: z.number().int().min(1).max(20).optional().default(1),
});

export const createTaskItemSchema = z
  .object({
    tempId: z.string().trim().min(1).max(80).optional(),
    projectId: z.string().uuid().optional(),
    title: z.string().trim().min(1, "Task title is required").max(200),
    description: z.string().trim().max(10_000).optional().default(""),
    type: taskTypeSchema.optional().default("feature"),
    status: taskStatusSchema.optional().default("backlog"),
    priority: taskPrioritySchema.optional().default("medium"),
    position: z.number().finite().optional(),
    assignedAgentId: z.string().trim().min(1).nullable().optional(),
    requiresHumanReview: z.boolean().optional().default(false),
    acceptanceCriteria: z
      .array(acceptanceCriterionInputSchema)
      .optional()
      .default([]),
    targetFiles: z.array(z.string().trim().min(1)).optional().default([]),
    filesTouched: z.array(z.string().trim().min(1)).optional().default([]),
    blockerQuestion: z.string().trim().min(1).nullable().optional(),
    handoffNotes: z.string().trim().nullable().optional(),
    dependsOnTaskIds: z.array(z.string().uuid()).optional().default([]),
    dependsOnTempIds: z.array(z.string().trim().min(1)).optional().default([]),
    dependsOnCodes: z.array(z.string().trim().min(1)).optional().default([]),
  })
  .superRefine((data, ctx) => {
    if (data.status === "ready" && data.acceptanceCriteria.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["acceptanceCriteria"],
        message:
          "Tasks created directly in 'ready' status must include at least one acceptance criterion.",
      });
    }
    if (data.status === "blocked" && !data.blockerQuestion?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["blockerQuestion"],
        message: "Tasks in 'blocked' status require a non-empty blockerQuestion.",
      });
    }
  });

export const createBatchTasksSchema = z.object({
  projectId: z.string().uuid().optional(),
  tasks: z
    .array(createTaskItemSchema)
    .min(1, "Batch creation requires at least one task")
    .max(100, "Cannot create more than 100 tasks in a single batch"),
});

export const createTasksRequestSchema = z.union([
  createBatchTasksSchema,
  createTaskItemSchema,
]);

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(10_000).optional(),
  type: taskTypeSchema.optional(),
  status: taskStatusSchema.optional(),
  priority: taskPrioritySchema.optional(),
  position: z.number().finite().optional(),
  assignedAgentId: z.string().trim().min(1).nullable().optional(),
  requiresHumanReview: z.boolean().optional(),
  acceptanceCriteria: z.array(acceptanceCriterionInputSchema).optional(),
  targetFiles: z.array(z.string().trim().min(1)).optional(),
  filesTouched: z.array(z.string().trim().min(1)).optional(),
  blockerQuestion: z.string().trim().nullable().optional(),
  humanAnswer: z.string().trim().nullable().optional(),
  handoffNotes: z.string().trim().nullable().optional(),
  completionSummary: z.string().trim().nullable().optional(),
  dependsOnTaskIds: z.array(z.string().uuid()).optional(),
  force: z.boolean().optional().default(false),
  reviewAction: z.enum(["approve", "reject"]).optional(),
  reviewFeedback: z.string().trim().optional(),
});

export const updateTaskProgressSchema = z
  .object({
    criterionId: z.string().trim().min(1).optional(),
    criterionIndex: z.number().int().min(0).optional(),
    done: z.boolean().optional().default(true),
    criteriaUpdates: z
      .array(
        z.object({
          id: z.string().trim().min(1).optional(),
          index: z.number().int().min(0).optional(),
          done: z.boolean(),
        })
      )
      .optional(),
    filesTouched: z.array(z.string().trim().min(1)).optional(),
    logNote: z.string().trim().min(1).max(4000).optional(),
    handoffNote: z.string().trim().min(1).max(4000).optional(),
  })
  .refine(
    (data) =>
      data.criterionId !== undefined ||
      data.criterionIndex !== undefined ||
      (data.criteriaUpdates && data.criteriaUpdates.length > 0) ||
      (data.filesTouched && data.filesTouched.length > 0) ||
      Boolean(data.logNote) ||
      Boolean(data.handoffNote),
    {
      message:
        "Provide at least one progress update: criterionId, criterionIndex, criteriaUpdates, filesTouched, logNote, or handoffNote.",
    }
  );

export const resolveBlockSchema = z.object({
  humanAnswer: z
    .string()
    .trim()
    .min(1, "humanAnswer is required to resolve a blocked task")
    .max(5000),
  targetStatus: z.enum(["ready", "in_progress"]).optional().default("ready"),
  handoffNote: z.string().trim().max(4000).optional(),
});

export const registerAgentSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, "Agent id is required")
    .max(100)
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "Agent id must contain only letters, numbers, dots, underscores, or hyphens"
    ),
  name: z.string().trim().min(1, "Agent name is required").max(120),
  role: z.string().trim().min(1).max(80).optional().default("developer"),
  status: agentStatusSchema.optional(),
});

export const claimTaskSchema = z.object({
  projectId: z.string().uuid().optional(),
  projectSlug: z.string().trim().min(1).optional(),
  agentId: z.string().trim().min(1).optional(),
  agentName: z.string().trim().min(1).max(120).optional(),
  agentRole: z.string().trim().min(1).max(80).optional(),
  preferredTypes: z.array(taskTypeSchema).optional(),
});

export const releaseAgentSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
  targetStatus: z.enum(["ready", "backlog"]).optional().default("ready"),
});

export const boardQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  projectSlug: z.string().trim().min(1).optional(),
  eventLimit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export const tasksQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  status: taskStatusSchema.optional(),
  assignedAgentId: z.string().trim().min(1).optional(),
  priority: taskPrioritySchema.optional(),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type CreateTaskItemInput = z.infer<typeof createTaskItemSchema>;
export type CreateBatchTasksInput = z.infer<typeof createBatchTasksSchema>;
export type CreateTasksRequestInput = z.infer<typeof createTasksRequestSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type UpdateTaskProgressInput = z.infer<typeof updateTaskProgressSchema>;
export type ResolveBlockInput = z.infer<typeof resolveBlockSchema>;
export type RegisterAgentInput = z.infer<typeof registerAgentSchema>;
export type ClaimTaskInput = z.infer<typeof claimTaskSchema>;
export type ReleaseAgentInput = z.infer<typeof releaseAgentSchema>;
