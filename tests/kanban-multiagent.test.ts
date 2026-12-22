import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getAgents, POST as registerAgent } from "@/app/api/agents/route";
import { POST as releaseAgent } from "@/app/api/agents/[id]/release/route";
import { POST as claimNextTaskRoute } from "@/app/api/agents/claim/route";
import { GET as getBoard } from "@/app/api/board/route";
import { POST as createProject } from "@/app/api/projects/route";
import {
  DELETE as deleteTask,
  GET as getTask,
  PATCH as updateTask,
} from "@/app/api/tasks/[id]/route";
import { PATCH as updateTaskProgress } from "@/app/api/tasks/[id]/progress/route";
import { POST as resolveTaskBlock } from "@/app/api/tasks/[id]/resolve-block/route";
import { GET as listTasks, POST as createTasks } from "@/app/api/tasks/route";
import { db, pool } from "@/db";
import { agents, projects, taskEvents } from "@/db/schema";
import type {
  AgentDTO,
  ApiErrorResponse,
  BoardSnapshotDTO,
  ProjectDTO,
  TaskDTO,
  TaskEventDTO,
} from "@/types/kanban";

const BASE_URL = "http://localhost:3000";
const TEST_AGENT_A = "test-agent-a";
const TEST_AGENT_B = "test-agent-b";

function makeRequest(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    actorType?: "human" | "agent";
    agentId?: string;
    agentName?: string;
    agentRole?: string;
    actorId?: string;
  }
): NextRequest {
  const headers = new Headers();
  const method = options?.method ?? "GET";

  if (options?.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options?.actorType) {
    headers.set("x-actor-type", options.actorType);
  }
  if (options?.agentId) {
    headers.set("x-agent-id", options.agentId);
  }
  if (options?.agentName) {
    headers.set("x-agent-name", options.agentName);
  }
  if (options?.agentRole) {
    headers.set("x-agent-role", options.agentRole);
  }
  if (options?.actorId) {
    headers.set("x-actor-id", options.actorId);
  }

  return new NextRequest(`${BASE_URL}${path}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function routeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe("Agent Kanban Multi-Agent API & Guardrails (CU-01 to CU-05)", () => {
  let testProject: ProjectDTO;
  let taskT1: TaskDTO;
  let taskT2: TaskDTO;
  let taskT3: TaskDTO;

  beforeAll(async () => {
    // Clean up any leftover test agents from a previous interrupted run
    await db
      .delete(agents)
      .where(inArray(agents.id, [TEST_AGENT_A, TEST_AGENT_B]));

    // Create an isolated test project so seed project 'core-platform' stays untouched
    const projectSlug = `vitest-suite-${Date.now()}`;
    const createProjRes = await createProject(
      makeRequest("/api/projects", {
        method: "POST",
        actorType: "human",
        actorId: "vitest-runner",
        body: {
          name: "Vitest Multi-Agent Suite",
          slug: projectSlug,
          wipLimitPerAgent: 1,
        },
      })
    );
    expect(createProjRes.status).toBe(201);
    const projData = (await createProjRes.json()) as { project: ProjectDTO };
    testProject = projData.project;

    // Register dedicated test agents
    const regA = await registerAgent(
      makeRequest("/api/agents", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          id: TEST_AGENT_A,
          name: "Test Agent Alpha",
          role: "architect",
        },
      })
    );
    expect([200, 201]).toContain(regA.status);

    const regB = await registerAgent(
      makeRequest("/api/agents", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_B,
        body: {
          id: TEST_AGENT_B,
          name: "Test Agent Beta",
          role: "developer",
        },
      })
    );
    expect([200, 201]).toContain(regB.status);
  });

  afterAll(async () => {
    // Cascade deletes tasks, task_dependencies, and task_events belonging to testProject
    if (testProject?.id) {
      await db.delete(projects).where(eq(projects.id, testProject.id));
    }
    await db
      .delete(agents)
      .where(inArray(agents.id, [TEST_AGENT_A, TEST_AGENT_B]));
    await pool.end();
  });

  it("CU-01: creates a batch work plan with tempId dependencies and colliding targetFiles, keeping dependent task unclaimable", async () => {
    const res = await createTasks(
      makeRequest("/api/tasks", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          projectId: testProject.id,
          tasks: [
            {
              tempId: "t1",
              title: "Implement core auth engine",
              description: "Foundational task with human review required",
              type: "feature",
              status: "ready",
              priority: "high",
              requiresHumanReview: true,
              targetFiles: ["src/shared/core.ts"],
              acceptanceCriteria: [
                "Create token signer",
                "Add verification middleware",
                "Write unit tests",
              ],
            },
            {
              tempId: "t2",
              title: "Build dependent session endpoint",
              description: "Depends on T1 via tempId; critical priority",
              type: "feature",
              status: "ready",
              priority: "critical",
              requiresHumanReview: false,
              targetFiles: ["src/feature/session.ts"],
              dependsOnTempIds: ["t1"],
              acceptanceCriteria: [
                "Expose /api/session route",
                "Return verified session payload",
              ],
            },
            {
              tempId: "t3",
              title: "Refactor shared core helpers",
              description: "Collides on src/shared/core.ts with T1",
              type: "refactor",
              status: "ready",
              priority: "medium",
              requiresHumanReview: false,
              targetFiles: ["src/shared/core.ts", "src/shared/helpers.ts"],
              acceptanceCriteria: [
                "Extract shared helper utilities",
                "Preserve backward compatibility",
              ],
            },
          ],
        },
      })
    );

    expect(res.status).toBe(201);
    const data = (await res.json()) as { tasks: TaskDTO[]; count: number };
    expect(data.count).toBe(3);
    expect(data.tasks).toHaveLength(3);

    [taskT1, taskT2, taskT3] = data.tasks;
    expect(taskT1.code).toBe("KAN-1");
    expect(taskT2.code).toBe("KAN-2");
    expect(taskT3.code).toBe("KAN-3");

    // T2 must depend on T1's real persisted UUID
    expect(taskT2.dependsOnTaskIds).toEqual([taskT1.id]);
    expect(taskT1.acceptanceCriteria).toHaveLength(3);

    // Verify board snapshot reflects our isolated project cleanly
    const boardRes = await getBoard(
      makeRequest(`/api/board?projectId=${testProject.id}`, {
        method: "GET",
      })
    );
    expect(boardRes.status).toBe(200);
    const snapshot = (await boardRes.json()) as BoardSnapshotDTO;
    expect(snapshot.project.id).toBe(testProject.id);
    expect(snapshot.tasks).toHaveLength(3);

    // Verify task list filter by projectId
    const listRes = await listTasks(
      makeRequest(`/api/tasks?projectId=${testProject.id}&status=ready`, {
        method: "GET",
      })
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { tasks: TaskDTO[] };
    expect(listData.tasks).toHaveLength(3);
  });

  it("CU-02a: concurrent Promise.all claims never assign the same task to two agents", async () => {
    // Create two temporary non-colliding critical tasks so both agents can claim simultaneously
    const batchRes = await createTasks(
      makeRequest("/api/tasks", {
        method: "POST",
        actorType: "human",
        body: {
          projectId: testProject.id,
          tasks: [
            {
              title: "Parallel worker A",
              status: "ready",
              priority: "critical",
              targetFiles: ["src/parallel/worker-a.ts"],
              acceptanceCriteria: ["Implement worker A"],
            },
            {
              title: "Parallel worker B",
              status: "ready",
              priority: "critical",
              targetFiles: ["src/parallel/worker-b.ts"],
              acceptanceCriteria: ["Implement worker B"],
            },
          ],
        },
      })
    );
    expect(batchRes.status).toBe(201);
    const { tasks: parallelTasks } = (await batchRes.json()) as {
      tasks: TaskDTO[];
    };
    const parallelIds = new Set(parallelTasks.map((t) => t.id));

    // Fire both claims simultaneously
    const [resA, resB] = await Promise.all([
      claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: TEST_AGENT_A,
          body: { projectId: testProject.id, agentId: TEST_AGENT_A },
        })
      ),
      claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: TEST_AGENT_B,
          body: { projectId: testProject.id, agentId: TEST_AGENT_B },
        })
      ),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const claimA = (await resA.json()) as {
      claimed: boolean;
      task: TaskDTO | null;
    };
    const claimB = (await resB.json()) as {
      claimed: boolean;
      task: TaskDTO | null;
    };

    expect(claimA.claimed).toBe(true);
    expect(claimB.claimed).toBe(true);
    expect(claimA.task).not.toBeNull();
    expect(claimB.task).not.toBeNull();
    expect(claimA.task!.id).not.toBe(claimB.task!.id);
    expect(parallelIds.has(claimA.task!.id)).toBe(true);
    expect(parallelIds.has(claimB.task!.id)).toBe(true);
    // Dependent task T2 (also critical) must NEVER have been claimed
    expect(claimA.task!.id).not.toBe(taskT2.id);
    expect(claimB.task!.id).not.toBe(taskT2.id);

    // Release both agents and clean up the two temporary parallel tasks
    await Promise.all([
      releaseAgent(
        makeRequest(`/api/agents/${TEST_AGENT_A}/release`, {
          method: "POST",
          actorType: "human",
          body: { reason: "Reset after parallel concurrency test" },
        }),
        routeParams(TEST_AGENT_A)
      ),
      releaseAgent(
        makeRequest(`/api/agents/${TEST_AGENT_B}/release`, {
          method: "POST",
          actorType: "human",
          body: { reason: "Reset after parallel concurrency test" },
        }),
        routeParams(TEST_AGENT_B)
      ),
    ]);

    for (const pTask of parallelTasks) {
      const delRes = await deleteTask(
        makeRequest(`/api/tasks/${pTask.id}`, {
          method: "DELETE",
          actorType: "human",
        }),
        routeParams(pTask.id)
      );
      expect(delRes.status).toBe(200);
    }
  });

  it("CU-02b: enforces dependency gating, skips file-colliding tasks on concurrent claim, and enforces WIP limit", async () => {
    // Launch concurrent claims against {T1 (high, core.ts), T2 (critical, dep on T1), T3 (medium, core.ts)}
    const [resA, resB] = await Promise.all([
      claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: TEST_AGENT_A,
          body: { projectId: testProject.id, agentId: TEST_AGENT_A },
        })
      ),
      claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: TEST_AGENT_B,
          body: { projectId: testProject.id, agentId: TEST_AGENT_B },
        })
      ),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    type ClaimPayload = {
      claimed: boolean;
      task: TaskDTO | null;
      agent: AgentDTO;
      reason?: string;
      skippedDueToCollision: Array<{
        taskId: string;
        code: string;
        conflictingFiles: string[];
        conflictingTaskCodes: string[];
      }>;
    };

    const payloadA = (await resA.json()) as ClaimPayload;
    const payloadB = (await resB.json()) as ClaimPayload;

    // Exactly one agent must win T1; the other must be blocked by file collision on T3 (and T2 is gated by dependency)
    const results = [payloadA, payloadB];
    const winners = results.filter((r) => r.claimed);
    const losers = results.filter((r) => !r.claimed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    const winner = winners[0];
    const loser = losers[0];

    expect(winner.task!.id).toBe(taskT1.id);
    expect(winner.task!.status).toBe("in_progress");
    expect(winner.agent.status).toBe("working");

    // The losing agent must skip T3 due to file collision on src/shared/core.ts and never claim T2
    expect(loser.task).toBeNull();
    expect(loser.reason).toBe("ALL_READY_TASKS_COLLIDE");
    expect(loser.skippedDueToCollision).toHaveLength(1);
    expect(loser.skippedDueToCollision[0].taskId).toBe(taskT3.id);
    expect(loser.skippedDueToCollision[0].conflictingFiles).toContain(
      "src/shared/core.ts"
    );

    // Winner trying to claim a second task must receive 409 WIP_LIMIT_EXCEEDED
    const winnerId = winner.agent.id;
    const wipRes = await claimNextTaskRoute(
      makeRequest("/api/agents/claim", {
        method: "POST",
        actorType: "agent",
        agentId: winnerId,
        body: { projectId: testProject.id, agentId: winnerId },
      })
    );
    expect(wipRes.status).toBe(409);
    const wipErr = (await wipRes.json()) as ApiErrorResponse;
    expect(wipErr.code).toBe("WIP_LIMIT_EXCEEDED");

    // Normalize ownership so TEST_AGENT_A holds T1 for subsequent tests (CU-03..CU-05)
    if (winnerId !== TEST_AGENT_A) {
      await releaseAgent(
        makeRequest(`/api/agents/${winnerId}/release`, {
          method: "POST",
          actorType: "human",
          body: { reason: "Transfer to TEST_AGENT_A for deterministic flow" },
        }),
        routeParams(winnerId)
      );
      const claimByA = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: TEST_AGENT_A,
          body: { projectId: testProject.id, agentId: TEST_AGENT_A },
        })
      );
      const claimByAData = (await claimByA.json()) as ClaimPayload;
      expect(claimByAData.claimed).toBe(true);
      expect(claimByAData.task!.id).toBe(taskT1.id);
    }

    // Explicitly double-check TEST_AGENT_B still skips T3 due to collision with TEST_AGENT_A's T1
    const collisionCheckRes = await claimNextTaskRoute(
      makeRequest("/api/agents/claim", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_B,
        body: { projectId: testProject.id, agentId: TEST_AGENT_B },
      })
    );
    expect(collisionCheckRes.status).toBe(200);
    const collisionData = (await collisionCheckRes.json()) as ClaimPayload;
    expect(collisionData.claimed).toBe(false);
    expect(collisionData.skippedDueToCollision[0]?.code).toBe(taskT3.code);
  });

  it("CU-03: marks acceptance criteria individually, records filesTouched, and audits progress in task_events", async () => {
    const firstCriterionId = taskT1.acceptanceCriteria[0].id;

    // 1/3 by criterionId
    const prog1Res = await updateTaskProgress(
      makeRequest(`/api/tasks/${taskT1.id}/progress`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          criterionId: firstCriterionId,
          done: true,
          filesTouched: ["src/shared/core.ts"],
          logNote: "Implemented RS256 token signer",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(prog1Res.status).toBe(200);
    const prog1 = (await prog1Res.json()) as {
      task: TaskDTO;
      progress: { completed: number; total: number };
    };
    expect(prog1.progress).toEqual({ completed: 1, total: 3 });
    expect(prog1.task.filesTouched).toContain("src/shared/core.ts");

    // 2/3 by criterionIndex
    const prog2Res = await updateTaskProgress(
      makeRequest(`/api/tasks/${taskT1.id}/progress`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          criterionIndex: 1,
          done: true,
          filesTouched: ["src/shared/core.ts", "src/middleware/verify.ts"],
          logNote: "Added verification middleware",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(prog2Res.status).toBe(200);
    const prog2 = (await prog2Res.json()) as {
      task: TaskDTO;
      progress: { completed: number; total: number };
    };
    expect(prog2.progress).toEqual({ completed: 2, total: 3 });
    expect(prog2.task.filesTouched).toEqual([
      "src/shared/core.ts",
      "src/middleware/verify.ts",
    ]);

    // Verify TASK_PROGRESS events are persisted in task_events
    const eventsInDb = await db
      .select()
      .from(taskEvents)
      .where(eq(taskEvents.taskId, taskT1.id));
    const progressEvents = eventsInDb.filter(
      (e) => e.eventType === "TASK_PROGRESS"
    );
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);

    // Also verify GET /api/tasks/[id] returns updated task & events
    const taskDetailRes = await getTask(
      makeRequest(`/api/tasks/${taskT1.id}`, { method: "GET" }),
      routeParams(taskT1.id)
    );
    expect(taskDetailRes.status).toBe(200);
    const taskDetail = (await taskDetailRes.json()) as {
      task: TaskDTO;
      events: TaskEventDTO[];
    };
    expect(taskDetail.task.acceptanceCriteria.filter((c) => c.done)).toHaveLength(
      2
    );
    expect(taskDetail.events.some((e) => e.eventType === "TASK_PROGRESS")).toBe(
      true
    );
  });

  it("CU-04: rejects blocking without a question (422), frees agent on block, and returns task to ready with humanAnswer on resolve-block", async () => {
    // Attempt to block without blockerQuestion -> 422 BLOCKER_QUESTION_REQUIRED
    const badBlockRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "blocked",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(badBlockRes.status).toBe(422);
    const badBlockErr = (await badBlockRes.json()) as ApiErrorResponse;
    expect(badBlockErr.code).toBe("BLOCKER_QUESTION_REQUIRED");

    // Block with a valid blockerQuestion -> 200 and agent becomes idle
    const blockRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "blocked",
          blockerQuestion: "Should refresh tokens rotate on every use?",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(blockRes.status).toBe(200);
    const blockedData = (await blockRes.json()) as { task: TaskDTO };
    expect(blockedData.task.status).toBe("blocked");
    expect(blockedData.task.blockerQuestion).toBe(
      "Should refresh tokens rotate on every use?"
    );

    // Confirm TEST_AGENT_A is now idle
    const agentsRes = await getAgents(
      makeRequest("/api/agents", { method: "GET" })
    );
    const agentsList = (await agentsRes.json()) as { agents: AgentDTO[] };
    const agentA = agentsList.agents.find((a) => a.id === TEST_AGENT_A);
    expect(agentA?.status).toBe("idle");
    expect(agentA?.currentTaskId).toBeNull();

    // Human resolves blocker -> task returns to 'ready' with humanAnswer
    const resolveRes = await resolveTaskBlock(
      makeRequest(`/api/tasks/${taskT1.id}/resolve-block`, {
        method: "POST",
        actorType: "human",
        actorId: "human-lead",
        body: {
          humanAnswer: "Yes, rotate refresh tokens on every use with reuse detection.",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(resolveRes.status).toBe(200);
    const resolvedData = (await resolveRes.json()) as { task: TaskDTO };
    expect(resolvedData.task.status).toBe("ready");
    expect(resolvedData.task.blockerQuestion).toBeNull();
    expect(resolvedData.task.humanAnswer).toBe(
      "Yes, rotate refresh tokens on every use with reuse detection."
    );
    expect(resolvedData.task.assignedAgentId).toBeNull();

    // TEST_AGENT_A re-claims T1 (high priority > T3 medium) and receives humanAnswer
    const reclaimRes = await claimNextTaskRoute(
      makeRequest("/api/agents/claim", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: { projectId: testProject.id, agentId: TEST_AGENT_A },
      })
    );
    expect(reclaimRes.status).toBe(200);
    const reclaimed = (await reclaimRes.json()) as {
      claimed: boolean;
      task: TaskDTO | null;
    };
    expect(reclaimed.claimed).toBe(true);
    expect(reclaimed.task?.id).toBe(taskT1.id);
    expect(reclaimed.task?.humanAnswer).toBe(
      "Yes, rotate refresh tokens on every use with reuse detection."
    );
  });

  it("CU-05: enforces DoD (incomplete criteria, missing summary, human review required) and unblocks dependent T2 after human approval", async () => {
    // 1) Incomplete criteria (2/3 done) -> 409 DOD_INCOMPLETE_CRITERIA
    const incompleteRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "done",
          completionSummary: "Attempting early close",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(incompleteRes.status).toBe(409);
    const incompleteErr = (await incompleteRes.json()) as ApiErrorResponse;
    expect(incompleteErr.code).toBe("DOD_INCOMPLETE_CRITERIA");

    // 2) Complete remaining 3rd criterion -> 3/3
    const prog3Res = await updateTaskProgress(
      makeRequest(`/api/tasks/${taskT1.id}/progress`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          criterionIndex: 2,
          done: true,
          logNote: "Unit tests passing with rotating refresh tokens",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(prog3Res.status).toBe(200);
    const prog3 = (await prog3Res.json()) as {
      progress: { completed: number; total: number };
    };
    expect(prog3.progress).toEqual({ completed: 3, total: 3 });

    // 3) All criteria done, but missing completionSummary -> 409 DOD_MISSING_SUMMARY
    const missingSummaryRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "done",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(missingSummaryRes.status).toBe(409);
    const missingSummaryErr = (await missingSummaryRes.json()) as ApiErrorResponse;
    expect(missingSummaryErr.code).toBe("DOD_MISSING_SUMMARY");

    // 4) All criteria + summary, but requiresHumanReview=true -> 409 HUMAN_REVIEW_REQUIRED
    const directDoneRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "done",
          completionSummary:
            "Implemented core auth engine, middleware, and rotating refresh token tests.",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(directDoneRes.status).toBe(409);
    const humanRevErr = (await directDoneRes.json()) as ApiErrorResponse;
    expect(humanRevErr.code).toBe("HUMAN_REVIEW_REQUIRED");

    // 5) Agent submits to 'review' -> 200
    const submitReviewRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          status: "review",
          completionSummary:
            "Implemented core auth engine, middleware, and rotating refresh token tests.",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(submitReviewRes.status).toBe(200);
    const submittedTask = (await submitReviewRes.json()) as { task: TaskDTO };
    expect(submittedTask.task.status).toBe("review");

    // 6) Agent cannot self-approve a task requiring human review -> 403 HUMAN_REVIEW_REQUIRED
    const selfApproveRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "agent",
        agentId: TEST_AGENT_A,
        body: {
          reviewAction: "approve",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(selfApproveRes.status).toBe(403);
    const selfApproveErr = (await selfApproveRes.json()) as ApiErrorResponse;
    expect(selfApproveErr.code).toBe("HUMAN_REVIEW_REQUIRED");

    // 7) Human approves -> moves to 'done'
    const humanApproveRes = await updateTask(
      makeRequest(`/api/tasks/${taskT1.id}`, {
        method: "PATCH",
        actorType: "human",
        actorId: "human-reviewer",
        body: {
          reviewAction: "approve",
          reviewFeedback: "Solid implementation and test coverage.",
        },
      }),
      routeParams(taskT1.id)
    );
    expect(humanApproveRes.status).toBe(200);
    const approvedData = (await humanApproveRes.json()) as { task: TaskDTO };
    expect(approvedData.task.status).toBe("done");

    // 8) Dependent task T2 (critical priority) is NOW unblocked and claimable!
    const claimT2Res = await claimNextTaskRoute(
      makeRequest("/api/agents/claim", {
        method: "POST",
        actorType: "agent",
        agentId: TEST_AGENT_B,
        body: { projectId: testProject.id, agentId: TEST_AGENT_B },
      })
    );
    expect(claimT2Res.status).toBe(200);
    const claimT2 = (await claimT2Res.json()) as {
      claimed: boolean;
      task: TaskDTO | null;
    };
    expect(claimT2.claimed).toBe(true);
    expect(claimT2.task?.id).toBe(taskT2.id);
    expect(claimT2.task?.status).toBe("in_progress");
    expect(claimT2.task?.assignedAgentId).toBe(TEST_AGENT_B);
  });
});
