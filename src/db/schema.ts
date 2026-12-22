import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AcceptanceCriterion, ActorType } from "@/types/kanban";

export const taskStatusEnum = pgEnum("task_status", [
  "backlog",
  "ready",
  "in_progress",
  "blocked",
  "review",
  "done",
]);

export const taskPriorityEnum = pgEnum("task_priority", [
  "critical",
  "high",
  "medium",
  "low",
]);

export const taskTypeEnum = pgEnum("task_type", [
  "feature",
  "bug",
  "refactor",
  "chore",
  "research",
  "test",
]);

export const agentStatusEnum = pgEnum("agent_status", [
  "idle",
  "working",
  "offline",
]);

export const projects = pgTable("projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  repoPath: text("repo_path"),
  wipLimitPerAgent: integer("wip_limit_per_agent").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const agents = pgTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role").notNull().default("developer"),
  status: agentStatusEnum("status").notNull().default("idle"),
  currentTaskId: uuid("current_task_id"),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    type: taskTypeEnum("type").notNull().default("feature"),
    status: taskStatusEnum("status").notNull().default("backlog"),
    priority: taskPriorityEnum("priority").notNull().default("medium"),
    position: doublePrecision("position").notNull().default(1000),
    assignedAgentId: text("assigned_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    requiresHumanReview: boolean("requires_human_review")
      .notNull()
      .default(false),
    acceptanceCriteria: jsonb("acceptance_criteria")
      .$type<AcceptanceCriterion[]>()
      .notNull()
      .default([]),
    targetFiles: jsonb("target_files").$type<string[]>().notNull().default([]),
    filesTouched: jsonb("files_touched")
      .$type<string[]>()
      .notNull()
      .default([]),
    blockerQuestion: text("blocker_question"),
    humanAnswer: text("human_answer"),
    handoffNotes: text("handoff_notes"),
    completionSummary: text("completion_summary"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("tasks_project_code_unique").on(table.projectId, table.code),
    index("tasks_project_status_idx").on(table.projectId, table.status),
    index("tasks_assigned_agent_idx").on(table.assignedAgentId),
  ]
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    dependsOnTaskId: uuid("depends_on_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.dependsOnTaskId] }),
    index("task_dependencies_depends_on_idx").on(table.dependsOnTaskId),
  ]
);

export const taskEvents = pgTable(
  "task_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    actorType: text("actor_type").$type<ActorType>().notNull(),
    actorId: text("actor_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("task_events_project_created_idx").on(
      table.projectId,
      table.createdAt
    ),
    index("task_events_task_created_idx").on(table.taskId, table.createdAt),
  ]
);

export type ProjectRow = typeof projects.$inferSelect;
export type NewProjectRow = typeof projects.$inferInsert;
export type AgentRow = typeof agents.$inferSelect;
export type NewAgentRow = typeof agents.$inferInsert;
export type TaskRow = typeof tasks.$inferSelect;
export type NewTaskRow = typeof tasks.$inferInsert;
export type TaskDependencyRow = typeof taskDependencies.$inferSelect;
export type TaskEventRow = typeof taskEvents.$inferSelect;
