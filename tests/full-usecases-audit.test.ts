import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getAgents, POST as registerAgent } from "@/app/api/agents/route";
import { POST as releaseAgent } from "@/app/api/agents/[id]/release/route";
import { POST as claimNextTaskRoute } from "@/app/api/agents/claim/route";
import { GET as getBoard } from "@/app/api/board/route";
import { GET as streamEvents } from "@/app/api/events/stream/route";
import {
  GET as listProjects,
  POST as createProject,
} from "@/app/api/projects/route";
import {
  DELETE as deleteTask,
  GET as getTask,
  PATCH as updateTask,
} from "@/app/api/tasks/[id]/route";
import { PATCH as updateTaskProgress } from "@/app/api/tasks/[id]/progress/route";
import { POST as resolveTaskBlock } from "@/app/api/tasks/[id]/resolve-block/route";
import { GET as listTasks, POST as createTasks } from "@/app/api/tasks/route";
import { db, pool } from "@/db";
import { agents, projects, taskDependencies, taskEvents } from "@/db/schema";
import { subscribeBoardEvents } from "@/server/events/sseBus";
import type {
  AgentDTO,
  ApiErrorResponse,
  BoardSnapshotDTO,
  BoardSSEEvent,
  ProjectDTO,
  TaskDTO,
  TaskEventDTO,
} from "@/types/kanban";
import { KanbanApiClient, KanbanApiError } from "../mcp/apiClient";
import { createKanbanMcpServer } from "../mcp/server";

const BASE_URL = "http://localhost:3000";
const RUN_TAG = `${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 6)}`;

const createdProjectIds: string[] = [];
const createdAgentIds: string[] = [];

function trackProject(id: string): string {
  if (!createdProjectIds.includes(id)) {
    createdProjectIds.push(id);
  }
  return id;
}

function makeAgentId(suffix: string): string {
  const id = `uc-agent-${suffix}-${RUN_TAG}`;
  if (!createdAgentIds.includes(id)) {
    createdAgentIds.push(id);
  }
  return id;
}

function makeRequest(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    rawBody?: string;
    actorType?: "human" | "agent";
    agentId?: string;
    agentName?: string;
    agentRole?: string;
    actorId?: string;
    signal?: AbortSignal;
  }
): NextRequest {
  const headers = new Headers();
  const method = options?.method ?? "GET";

  if (options?.body !== undefined || options?.rawBody !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options?.actorType) headers.set("x-actor-type", options.actorType);
  if (options?.agentId) headers.set("x-agent-id", options.agentId);
  if (options?.agentName) headers.set("x-agent-name", options.agentName);
  if (options?.agentRole) headers.set("x-agent-role", options.agentRole);
  if (options?.actorId) headers.set("x-actor-id", options.actorId);

  const body =
    options?.rawBody !== undefined
      ? options.rawBody
      : options?.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;

  return new NextRequest(`${BASE_URL}${path}`, {
    method,
    headers,
    body,
    signal: options?.signal,
  });
}

function routeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function createIsolatedProject(opts?: {
  name?: string;
  slug?: string;
  repoPath?: string | null;
  wipLimitPerAgent?: number;
}): Promise<ProjectDTO> {
  const res = await createProject(
    makeRequest("/api/projects", {
      method: "POST",
      actorType: "human",
      actorId: "uc-audit-runner",
      body: {
        name: opts?.name ?? `UC Audit Project ${RUN_TAG}`,
        ...(opts?.slug !== undefined ? { slug: opts.slug } : {}),
        ...(opts?.repoPath !== undefined ? { repoPath: opts.repoPath } : {}),
        wipLimitPerAgent: opts?.wipLimitPerAgent ?? 1,
      },
    })
  );
  expect(res.status).toBe(201);
  const data = (await res.json()) as { project: ProjectDTO };
  trackProject(data.project.id);
  return data.project;
}

/**
 * Lightweight in-process HTTP bridge dispatching real HTTP fetch calls from
 * KanbanApiClient directly into our Next.js App Router route handlers.
 * Keeps tests 100% isolated from any running Docker/Next server and avoids
 * emitting SSE noise to the user's live browser.
 */
async function startInProcessApiBridge(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const urlPath = req.url ?? "/";
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }

      const nextReq = new NextRequest(`http://127.0.0.1${urlPath}`, {
        method,
        headers,
        body: method !== "GET" && method !== "HEAD" && rawBody ? rawBody : undefined,
      });

      const pathname = nextReq.nextUrl.pathname;
      let routeRes: Response;

      if (pathname === "/api/projects" && method === "GET") {
        routeRes = await listProjects(nextReq);
      } else if (pathname === "/api/projects" && method === "POST") {
        routeRes = await createProject(nextReq);
      } else if (pathname === "/api/board" && method === "GET") {
        routeRes = await getBoard(nextReq);
      } else if (pathname === "/api/agents" && method === "GET") {
        routeRes = await getAgents(nextReq);
      } else if (pathname === "/api/agents" && method === "POST") {
        routeRes = await registerAgent(nextReq);
      } else if (pathname === "/api/agents/claim" && method === "POST") {
        routeRes = await claimNextTaskRoute(nextReq);
      } else if (pathname === "/api/tasks" && method === "GET") {
        routeRes = await listTasks(nextReq);
      } else if (pathname === "/api/tasks" && method === "POST") {
        routeRes = await createTasks(nextReq);
      } else {
        const releaseMatch = /^\/api\/agents\/([^/]+)\/release$/.exec(pathname);
        const progressMatch = /^\/api\/tasks\/([^/]+)\/progress$/.exec(pathname);
        const resolveMatch = /^\/api\/tasks\/([^/]+)\/resolve-block$/.exec(pathname);
        const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);

        if (releaseMatch && method === "POST") {
          routeRes = await releaseAgent(
            nextReq,
            routeParams(decodeURIComponent(releaseMatch[1]))
          );
        } else if (progressMatch && method === "PATCH") {
          routeRes = await updateTaskProgress(
            nextReq,
            routeParams(decodeURIComponent(progressMatch[1]))
          );
        } else if (resolveMatch && method === "POST") {
          routeRes = await resolveTaskBlock(
            nextReq,
            routeParams(decodeURIComponent(resolveMatch[1]))
          );
        } else if (taskMatch && method === "GET") {
          routeRes = await getTask(
            nextReq,
            routeParams(decodeURIComponent(taskMatch[1]))
          );
        } else if (taskMatch && method === "PATCH") {
          routeRes = await updateTask(
            nextReq,
            routeParams(decodeURIComponent(taskMatch[1]))
          );
        } else if (taskMatch && method === "DELETE") {
          routeRes = await deleteTask(
            nextReq,
            routeParams(decodeURIComponent(taskMatch[1]))
          );
        } else {
          routeRes = new Response(JSON.stringify({ error: "Not found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }
      }

      res.statusCode = routeRes.status;
      routeRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const respText = await routeRes.text();
      res.end(respText);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
          code: "BRIDGE_ERROR",
        })
      );
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function parseMcpJsonResult(result: {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}): { isError: boolean; text: string; json?: Record<string, unknown> } {
  const first = result.content[0];
  const text = first && "text" in first && typeof first.text === "string" ? first.text : "";
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = undefined;
  }
  return { isError: Boolean(result.isError), text, json };
}

describe("Full System Use Cases Audit (Domains A - E)", () => {
  afterAll(async () => {
    if (createdProjectIds.length > 0) {
      await db
        .delete(projects)
        .where(inArray(projects.id, createdProjectIds));
    }
    if (createdAgentIds.length > 0) {
      await db.delete(agents).where(inArray(agents.id, createdAgentIds));
    }
    await pool.end();
  });

  // =========================================================================
  // DOMAIN A — Gestión de Proyectos y Tablero
  // =========================================================================
  describe("Domain A — Project & Board Management", () => {
    it("UC-01 & UC-02: creates projects, auto-deduplicates colliding generated slugs, and rejects duplicate explicit slugs with 409", async () => {
      const explicitSlug = `uc-audit-explicit-${RUN_TAG}`;
      const p1 = await createIsolatedProject({
        name: "Audit Explicit Project",
        slug: explicitSlug,
        repoPath: "C:/Developer/kanban",
        wipLimitPerAgent: 2,
      });

      expect(p1.slug).toBe(explicitSlug);
      expect(p1.repoPath).toBe("C:/Developer/kanban");
      expect(p1.wipLimitPerAgent).toBe(2);

      // Explicit duplicate slug -> 409 UNIQUE_CONFLICT
      const dupExplicitRes = await createProject(
        makeRequest("/api/projects", {
          method: "POST",
          actorType: "human",
          body: {
            name: "Another Name",
            slug: explicitSlug,
          },
        })
      );
      expect(dupExplicitRes.status).toBe(409);
      const dupErr = (await dupExplicitRes.json()) as ApiErrorResponse;
      expect(dupErr.code).toBe("UNIQUE_CONFLICT");

      // Auto-generated slug collision: create 3 projects with identical name rapidly
      const sharedName = `Slug Collision Audit ${RUN_TAG}`;
      const auto1 = await createIsolatedProject({ name: sharedName });
      const auto2 = await createIsolatedProject({ name: sharedName });
      const auto3 = await createIsolatedProject({ name: sharedName });

      const slugs = new Set([auto1.slug, auto2.slug, auto3.slug]);
      expect(slugs.size).toBe(3);
      expect(auto2.slug.startsWith(`${auto1.slug}-`)).toBe(true);
      expect(auto3.slug.startsWith(`${auto1.slug}-`)).toBe(true);
    });

    it("UC-03 & UC-04: lists projects, loads board snapshots by projectId, projectSlug, default, and handles 404 PROJECT_NOT_FOUND", async () => {
      const slug = `uc-audit-board-${RUN_TAG}`;
      const proj = await createIsolatedProject({
        name: "Board Snapshot Audit",
        slug,
      });

      // GET /api/projects
      const listRes = await listProjects(makeRequest("/api/projects"));
      expect(listRes.status).toBe(200);
      const listData = (await listRes.json()) as { projects: ProjectDTO[] };
      expect(listData.projects.some((p) => p.id === proj.id)).toBe(true);

      // GET /api/projects?projectSlug=... returns { projects, board }
      const listWithBoardRes = await listProjects(
        makeRequest(`/api/projects?projectSlug=${encodeURIComponent(slug)}`)
      );
      expect(listWithBoardRes.status).toBe(200);
      const listWithBoard = (await listWithBoardRes.json()) as {
        projects: ProjectDTO[];
        board: BoardSnapshotDTO;
      };
      expect(listWithBoard.board.project.id).toBe(proj.id);

      // GET /api/board by projectId
      const byIdRes = await getBoard(
        makeRequest(`/api/board?projectId=${proj.id}&eventLimit=10`)
      );
      expect(byIdRes.status).toBe(200);
      const byIdSnap = (await byIdRes.json()) as BoardSnapshotDTO;
      expect(byIdSnap.project.id).toBe(proj.id);
      expect(byIdSnap.recentEvents.some((e) => e.eventType === "PROJECT_CREATED")).toBe(
        true
      );

      // GET /api/board by projectSlug
      const bySlugRes = await getBoard(
        makeRequest(`/api/board?projectSlug=${encodeURIComponent(slug)}`)
      );
      expect(bySlugRes.status).toBe(200);
      const bySlugSnap = (await bySlugRes.json()) as BoardSnapshotDTO;
      expect(bySlugSnap.project.slug).toBe(slug);

      // GET /api/board default (read-only)
      const defaultRes = await getBoard(makeRequest("/api/board"));
      expect(defaultRes.status).toBe(200);
      const defaultSnap = (await defaultRes.json()) as BoardSnapshotDTO;
      expect(defaultSnap.project.id).toBeTruthy();

      // GET /api/board with unknown slug -> 404 PROJECT_NOT_FOUND
      const missingRes = await getBoard(
        makeRequest(`/api/board?projectSlug=nonexistent-${RUN_TAG}`)
      );
      expect(missingRes.status).toBe(404);
      const missingErr = (await missingRes.json()) as ApiErrorResponse;
      expect(missingErr.code).toBe("PROJECT_NOT_FOUND");
    });

    it("UC-05: streams SSE handshake, filters task events by projectId, and propagates global project:created", async () => {
      const projA = await createIsolatedProject({
        slug: `uc-sse-a-${RUN_TAG}`,
      });
      const projB = await createIsolatedProject({
        slug: `uc-sse-b-${RUN_TAG}`,
      });

      const ac = new AbortController();
      const sseRes = await streamEvents(
        makeRequest(`/api/events/stream?projectId=${projA.id}`, {
          signal: ac.signal,
        })
      );

      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(sseRes.body).not.toBeNull();

      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const receivedEvents: BoardSSEEvent[] = [];

      const readNextEvent = async (): Promise<BoardSSEEvent> => {
        while (true) {
          const splitIdx = buffer.indexOf("\n\n");
          if (splitIdx !== -1) {
            const rawFrame = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            const dataLine = rawFrame
              .split("\n")
              .find((l) => l.startsWith("data: "));
            if (dataLine) {
              const evt = JSON.parse(dataLine.slice(6)) as BoardSSEEvent;
              receivedEvents.push(evt);
              return evt;
            }
            continue;
          }
          const { value, done } = await reader.read();
          if (done) throw new Error("SSE stream closed unexpectedly");
          buffer += decoder.decode(value, { stream: true });
        }
      };

      // 1) Initial connected handshake
      const handshake = await readNextEvent();
      expect(handshake.type).toBe("connected");
      expect(handshake.projectId).toBe(projA.id);

      // 2) Create task in projB (must NOT arrive on projA stream)
      await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          actorType: "human",
          body: {
            projectId: projB.id,
            title: "Other project task",
            status: "backlog",
          },
        })
      );

      // 3) Create task in projA (MUST arrive)
      await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          actorType: "human",
          body: {
            projectId: projA.id,
            title: "Subscribed project task",
            status: "backlog",
          },
        })
      );

      const taskEvt = await readNextEvent();
      expect(taskEvt.type).toBe("task:created");
      expect(taskEvt.projectId).toBe(projA.id);

      // 4) Create a brand new project C (global project:created MUST propagate even with projectIdFilter!)
      const projC = await createIsolatedProject({
        slug: `uc-sse-c-${RUN_TAG}`,
      });
      const projEvt = await readNextEvent();
      expect(projEvt.type).toBe("project:created");
      expect(projEvt.projectId).toBe(projC.id);

      // Ensure projB's task:created was never delivered
      expect(
        receivedEvents.some(
          (e) => e.type === "task:created" && e.projectId === projB.id
        )
      ).toBe(false);

      ac.abort();
      await reader.cancel().catch(() => undefined);
    });
  });

  // =========================================================================
  // DOMAIN B — Planificación y Ciclo de Vida de Tareas
  // =========================================================================
  describe("Domain B — Task Planning & Lifecycle", () => {
    let project: ProjectDTO;
    let otherProject: ProjectDTO;

    beforeAll(async () => {
      project = await createIsolatedProject({
        slug: `uc-domain-b-${RUN_TAG}`,
      });
      otherProject = await createIsolatedProject({
        slug: `uc-domain-b-other-${RUN_TAG}`,
      });
    });

    it("UC-06: validates single task creation (backlog ok, ready without criteria -> 422, blocked without question -> 422)", async () => {
      // Ready without criteria -> 422
      const badReadyRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            title: "Ready without criteria",
            status: "ready",
            acceptanceCriteria: [],
          },
        })
      );
      expect(badReadyRes.status).toBe(422);
      const badReadyErr = (await badReadyRes.json()) as ApiErrorResponse;
      expect(badReadyErr.code).toBe("VALIDATION_ERROR");

      // Blocked without blockerQuestion -> 422
      const badBlockedRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            title: "Blocked without question",
            status: "blocked",
          },
        })
      );
      expect(badBlockedRes.status).toBe(422);

      // Valid single backlog task -> 201 KAN-1
      const okBacklogRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            title: "Foundation backlog item",
            status: "backlog",
            priority: "low",
          },
        })
      );
      expect(okBacklogRes.status).toBe(201);
      const { task: t1 } = (await okBacklogRes.json()) as { task: TaskDTO };
      expect(t1.code).toBe("KAN-1");
      expect(t1.status).toBe("backlog");
    });

    it("UC-07 & UC-08: creates batch plan with tempId, dependsOnTempIds, dependsOnCodes (case-insensitive), dependsOnTaskIds, incremental KAN-N, and rejects invalid deps", async () => {
      // Create an anchor task in project -> KAN-2
      const anchorRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            title: "Anchor ready task",
            status: "ready",
            acceptanceCriteria: ["Anchor criterion"],
          },
        })
      );
      expect(anchorRes.status).toBe(201);
      const { task: anchorTask } = (await anchorRes.json()) as { task: TaskDTO };
      expect(anchorTask.code).toBe("KAN-2");

      // Invalid tempId dependency -> 422 INVALID_DEPENDENCY
      const badDepRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            tasks: [
              {
                tempId: "x1",
                title: "Bad temp dep",
                status: "backlog",
                dependsOnTempIds: ["missing-temp"],
              },
            ],
          },
        })
      );
      expect(badDepRes.status).toBe(422);
      const badDepErr = (await badDepRes.json()) as ApiErrorResponse;
      expect(badDepErr.code).toBe("INVALID_DEPENDENCY");

      // Valid batch using tempId + dependsOnTempIds + dependsOnCodes (lowercase) + dependsOnTaskIds
      const batchRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: project.id,
            tasks: [
              {
                tempId: "step-a",
                title: "Step A",
                status: "ready",
                dependsOnCodes: ["kan-1"],
                acceptanceCriteria: ["Done A"],
              },
              {
                tempId: "step-b",
                title: "Step B",
                status: "ready",
                dependsOnTempIds: ["step-a"],
                dependsOnTaskIds: [anchorTask.id],
                acceptanceCriteria: ["Done B"],
              },
            ],
          },
        })
      );
      expect(batchRes.status).toBe(201);
      const batchData = (await batchRes.json()) as {
        tasks: TaskDTO[];
        count: number;
      };
      expect(batchData.count).toBe(2);
      expect(batchData.tasks[0].code).toBe("KAN-3");
      expect(batchData.tasks[1].code).toBe("KAN-4");
      expect(batchData.tasks[0].dependsOnTaskIds).toHaveLength(1);
      expect(batchData.tasks[1].dependsOnTaskIds).toEqual(
        expect.arrayContaining([batchData.tasks[0].id, anchorTask.id])
      );
    });

    it("UC-09, UC-10 & UC-11: filters tasks, fetches task detail+events, patches partial fields/position/deps, rejects cross-project deps, and deletes task cascading dependencies & freeing agent", async () => {
      const agentId = makeAgentId("b-del");
      // Create a task in otherProject for cross-project dependency rejection test
      const otherTaskRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: otherProject.id,
            title: "Task in other project",
            status: "backlog",
          },
        })
      );
      const { task: otherTask } = (await otherTaskRes.json()) as {
        task: TaskDTO;
      };

      // Filter GET /api/tasks by projectId + status + priority
      const listRes = await listTasks(
        makeRequest(
          `/api/tasks?projectId=${project.id}&status=backlog&priority=low`
        )
      );
      expect(listRes.status).toBe(200);
      const { tasks: filtered } = (await listRes.json()) as {
        tasks: TaskDTO[];
      };
      expect(filtered.length).toBeGreaterThanOrEqual(1);
      const kan1 = filtered.find((t) => t.code === "KAN-1")!;
      expect(kan1).toBeTruthy();

      // GET /api/tasks/[id] detail + events
      const detailRes = await getTask(
        makeRequest(`/api/tasks/${kan1.id}`),
        routeParams(kan1.id)
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        task: TaskDTO;
        events: TaskEventDTO[];
      };
      expect(detail.task.id).toBe(kan1.id);
      expect(detail.events.some((e) => e.eventType === "TASK_CREATED")).toBe(true);

      // Invalid UUID -> 400 INVALID_IDENTIFIER, Unknown UUID -> 404 TASK_NOT_FOUND
      const badUuidRes = await getTask(
        makeRequest("/api/tasks/not-a-uuid"),
        routeParams("not-a-uuid")
      );
      expect(badUuidRes.status).toBe(400);
      expect(((await badUuidRes.json()) as ApiErrorResponse).code).toBe(
        "INVALID_IDENTIFIER"
      );

      const missingTaskRes = await getTask(
        makeRequest("/api/tasks/00000000-0000-4000-8000-000000000000"),
        routeParams("00000000-0000-4000-8000-000000000000")
      );
      expect(missingTaskRes.status).toBe(404);

      // Partial PATCH: title, priority, position, targetFiles
      const patchRes = await updateTask(
        makeRequest(`/api/tasks/${kan1.id}`, {
          method: "PATCH",
          actorType: "human",
          body: {
            title: "Updated Foundation Item",
            priority: "high",
            position: 42.5,
            targetFiles: ["src/foundation.ts"],
          },
        }),
        routeParams(kan1.id)
      );
      expect(patchRes.status).toBe(200);
      const { task: patched } = (await patchRes.json()) as { task: TaskDTO };
      expect(patched.title).toBe("Updated Foundation Item");
      expect(patched.priority).toBe("high");
      expect(patched.position).toBe(42.5);
      expect(patched.targetFiles).toEqual(["src/foundation.ts"]);

      // Cross-project dependency in PATCH -> 422 INVALID_DEPENDENCY
      const crossDepRes = await updateTask(
        makeRequest(`/api/tasks/${kan1.id}`, {
          method: "PATCH",
          actorType: "human",
          body: {
            dependsOnTaskIds: [otherTask.id],
          },
        }),
        routeParams(kan1.id)
      );
      expect(crossDepRes.status).toBe(422);
      expect(((await crossDepRes.json()) as ApiErrorResponse).code).toBe(
        "INVALID_DEPENDENCY"
      );

      // Register agent, assign KAN-1 in_progress, then DELETE KAN-1 -> must cascade deps (KAN-3 depended on KAN-1) and free agent!
      await registerAgent(
        makeRequest("/api/agents", {
          method: "POST",
          body: { id: agentId, name: "Delete Test Agent", role: "developer" },
        })
      );
      await updateTask(
        makeRequest(`/api/tasks/${kan1.id}`, {
          method: "PATCH",
          actorType: "human",
          body: {
            status: "in_progress",
            assignedAgentId: agentId,
          },
        }),
        routeParams(kan1.id)
      );

      // Verify KAN-3 depends on KAN-1 before deletion
      const allBeforeRes = await listTasks(
        makeRequest(`/api/tasks?projectId=${project.id}`)
      );
      const kan3Before = (
        (await allBeforeRes.json()) as { tasks: TaskDTO[] }
      ).tasks.find((t) => t.code === "KAN-3")!;
      expect(kan3Before.dependsOnTaskIds).toContain(kan1.id);

      // DELETE KAN-1
      const delRes = await deleteTask(
        makeRequest(`/api/tasks/${kan1.id}`, {
          method: "DELETE",
          actorType: "human",
          actorId: "human-cleaner",
        }),
        routeParams(kan1.id)
      );
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { deleted: boolean; id: string };
      expect(delBody).toEqual({ deleted: true, id: kan1.id });

      // Dependency row referencing deleted KAN-1 must be gone via ON DELETE CASCADE
      const remainingDeps = await db
        .select()
        .from(taskDependencies)
        .where(eq(taskDependencies.dependsOnTaskId, kan1.id));
      expect(remainingDeps).toHaveLength(0);

      // KAN-3 now has empty dependsOnTaskIds
      const kan3AfterRes = await getTask(
        makeRequest(`/api/tasks/${kan3Before.id}`),
        routeParams(kan3Before.id)
      );
      const { task: kan3After } = (await kan3AfterRes.json()) as {
        task: TaskDTO;
      };
      expect(kan3After.dependsOnTaskIds).toEqual([]);

      // Agent must be synced back to idle with currentTaskId = null
      const [agentRow] = await db
        .select()
        .from(agents)
        .where(eq(agents.id, agentId));
      expect(agentRow.status).toBe("idle");
      expect(agentRow.currentTaskId).toBeNull();

      // TASK_DELETED event persisted
      const projectEvents = await db
        .select()
        .from(taskEvents)
        .where(eq(taskEvents.projectId, project.id));
      expect(
        projectEvents.some(
          (e) =>
            e.eventType === "TASK_DELETED" &&
            e.payload?.deletedTaskId === kan1.id
        )
      ).toBe(true);
    });
  });

  // =========================================================================
  // DOMAIN C — Coordinación Multi-Agente y Guardrails
  // =========================================================================
  describe("Domain C — Multi-Agent Coordination & Guardrails", () => {
    it("UC-12 & UC-13: returns 201 + agent:registered on new self-registration, 200 + agent:heartbeat on update, and auto-heartbeats via headers without clobbering working status", async () => {
      const agentId = makeAgentId("c-reg");
      const headerOnlyAgentId = makeAgentId("c-hdr");
      const sseEvents: BoardSSEEvent[] = [];
      const unsub = subscribeBoardEvents((e) => sseEvents.push(e));

      try {
        // First registration WITH x-agent-id header (the exact pattern KanbanApiClient uses)
        const firstRes = await registerAgent(
          makeRequest("/api/agents", {
            method: "POST",
            actorType: "agent",
            agentId,
            agentName: "Agent Reg One",
            agentRole: "architect",
            body: { id: agentId, name: "Agent Reg One", role: "architect" },
          })
        );
        expect(firstRes.status).toBe(201);
        const firstData = (await firstRes.json()) as { agent: AgentDTO };
        expect(firstData.agent.id).toBe(agentId);
        expect(
          sseEvents.some(
            (e) => e.type === "agent:registered" && e.agentId === agentId
          )
        ).toBe(true);

        // Second call -> 200 + agent:heartbeat
        const secondRes = await registerAgent(
          makeRequest("/api/agents", {
            method: "POST",
            actorType: "agent",
            agentId,
            body: { id: agentId, name: "Agent Reg Renamed", role: "qa" },
          })
        );
        expect(secondRes.status).toBe(200);
        const secondData = (await secondRes.json()) as { agent: AgentDTO };
        expect(secondData.agent.name).toBe("Agent Reg Renamed");
        expect(secondData.agent.role).toBe("qa");
        expect(
          sseEvents.some(
            (e) => e.type === "agent:heartbeat" && e.agentId === agentId
          )
        ).toBe(true);

        // Header-only auto-registration & heartbeat via GET /api/agents
        const hdrRes = await getAgents(
          makeRequest("/api/agents", {
            method: "GET",
            actorType: "agent",
            agentId: headerOnlyAgentId,
            agentName: "Header Auto Agent",
            agentRole: "reviewer",
          })
        );
        expect(hdrRes.status).toBe(200);
        const { agents: allAgents } = (await hdrRes.json()) as {
          agents: AgentDTO[];
        };
        const foundHdr = allAgents.find((a) => a.id === headerOnlyAgentId);
        expect(foundHdr).toBeTruthy();
        expect(foundHdr?.name).toBe("Header Auto Agent");
        expect(foundHdr?.role).toBe("reviewer");
      } finally {
        unsub();
      }
    });

    it("UC-14, UC-15, UC-16 & UC-17: verifies priority+position ordering, preferredTypes filter, dependency gating, concurrent claim exclusivity, and 422 AGENT_ID_REQUIRED", async () => {
      const proj = await createIsolatedProject({
        slug: `uc-domain-c-claim-${RUN_TAG}`,
        wipLimitPerAgent: 1,
      });
      const ag1 = makeAgentId("c-claim-1");
      const ag2 = makeAgentId("c-claim-2");
      const ag3 = makeAgentId("c-claim-3");

      // Missing agentId -> 422 AGENT_ID_REQUIRED
      const missingAgentRes = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "human",
          body: { projectId: proj.id },
        })
      );
      expect(missingAgentRes.status).toBe(422);
      expect(((await missingAgentRes.json()) as ApiErrorResponse).code).toBe(
        "AGENT_ID_REQUIRED"
      );

      // Seed tasks with varied priority, position, type, and dependency
      const batchRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: proj.id,
            tasks: [
              {
                tempId: "p-low",
                title: "Low bug task",
                type: "bug",
                status: "ready",
                priority: "low",
                position: 100,
                targetFiles: ["src/bug.ts"],
                acceptanceCriteria: ["Fix bug"],
              },
              {
                tempId: "p-crit-2",
                title: "Critical feature later position",
                type: "feature",
                status: "ready",
                priority: "critical",
                position: 500,
                targetFiles: ["src/crit2.ts"],
                acceptanceCriteria: ["Ship crit 2"],
              },
              {
                tempId: "p-crit-1",
                title: "Critical feature earlier position",
                type: "feature",
                status: "ready",
                priority: "critical",
                position: 200,
                targetFiles: ["src/crit1.ts"],
                acceptanceCriteria: ["Ship crit 1"],
              },
              {
                tempId: "p-gated",
                title: "Gated critical test task",
                type: "test",
                status: "ready",
                priority: "critical",
                position: 50,
                dependsOnTempIds: ["p-crit-1"],
                targetFiles: ["src/gated.test.ts"],
                acceptanceCriteria: ["Run test"],
              },
            ],
          },
        })
      );
      expect(batchRes.status).toBe(201);
      const { tasks: created } = (await batchRes.json()) as {
        tasks: TaskDTO[];
      };
      const [bugTask, critLater, critEarlier, gatedTask] = created;

      // preferredTypes=['bug'] skips critical features and picks low-priority bug!
      const bugClaimRes = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag1,
          body: {
            projectId: proj.id,
            agentId: ag1,
            preferredTypes: ["bug"],
          },
        })
      );
      expect(bugClaimRes.status).toBe(200);
      const bugClaim = (await bugClaimRes.json()) as {
        claimed: boolean;
        task: TaskDTO | null;
      };
      expect(bugClaim.claimed).toBe(true);
      expect(bugClaim.task?.id).toBe(bugTask.id);

      // preferredTypes=['research'] -> NO_ELIGIBLE_TASKS
      const noMatchRes = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag2,
          body: {
            projectId: proj.id,
            agentId: ag2,
            preferredTypes: ["research"],
          },
        })
      );
      const noMatch = (await noMatchRes.json()) as {
        claimed: boolean;
        reason?: string;
      };
      expect(noMatch.claimed).toBe(false);
      expect(noMatch.reason).toBe("NO_ELIGIBLE_TASKS");

      // Concurrent claims by ag2 and ag3: must pick critEarlier & critLater (never gatedTask, never same task!)
      const [res2, res3] = await Promise.all([
        claimNextTaskRoute(
          makeRequest("/api/agents/claim", {
            method: "POST",
            actorType: "agent",
            agentId: ag2,
            body: { projectId: proj.id, agentId: ag2 },
          })
        ),
        claimNextTaskRoute(
          makeRequest("/api/agents/claim", {
            method: "POST",
            actorType: "agent",
            agentId: ag3,
            body: { projectId: proj.id, agentId: ag3 },
          })
        ),
      ]);
      const c2 = (await res2.json()) as { claimed: boolean; task: TaskDTO | null };
      const c3 = (await res3.json()) as { claimed: boolean; task: TaskDTO | null };
      expect(c2.claimed).toBe(true);
      expect(c3.claimed).toBe(true);
      const claimedIds = new Set([c2.task!.id, c3.task!.id]);
      expect(claimedIds.size).toBe(2);
      expect(claimedIds.has(critEarlier.id)).toBe(true);
      expect(claimedIds.has(critLater.id)).toBe(true);
      expect(claimedIds.has(gatedTask.id)).toBe(false);

      // Verify deterministic tie-breaking by position: release both and claim sequentially -> must pick critEarlier (pos 200) before critLater (pos 500)
      await releaseAgent(
        makeRequest(`/api/agents/${ag2}/release`, { method: "POST" }),
        routeParams(ag2)
      );
      await releaseAgent(
        makeRequest(`/api/agents/${ag3}/release`, { method: "POST" }),
        routeParams(ag3)
      );

      const orderedRes = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag2,
          body: { projectId: proj.id, agentId: ag2 },
        })
      );
      const ordered = (await orderedRes.json()) as {
        claimed: boolean;
        task: TaskDTO | null;
      };
      expect(ordered.task?.id).toBe(critEarlier.id);
    });

    it("UC-18, UC-19, UC-20 & UC-21: verifies wipLimitGuard (incl. wip=2), fileCollisionGuard (normalized paths + PATCH 409), human force override vs agent force rejection, and agent release", async () => {
      const proj = await createIsolatedProject({
        slug: `uc-domain-c-guards-${RUN_TAG}`,
        wipLimitPerAgent: 1,
      });
      const ag1 = makeAgentId("c-guard-1");
      const ag2 = makeAgentId("c-guard-2");

      const batchRes = await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: proj.id,
            tasks: [
              {
                title: "Task A edits auth.ts",
                status: "ready",
                priority: "high",
                targetFiles: ["src/auth/login.ts"],
                acceptanceCriteria: ["Done A"],
              },
              {
                title: "Task B collides via Windows/relative path",
                status: "ready",
                priority: "medium",
                targetFiles: [".\\src\\auth\\login.ts"],
                acceptanceCriteria: ["Done B"],
              },
              {
                title: "Task C non-colliding",
                status: "ready",
                priority: "low",
                targetFiles: ["src/other/isolated.ts"],
                acceptanceCriteria: ["Done C"],
              },
            ],
          },
        })
      );
      const { tasks: [tA, tB, tC] } = (await batchRes.json()) as {
        tasks: TaskDTO[];
      };

      // ag1 claims tA
      const cA = (await (
        await claimNextTaskRoute(
          makeRequest("/api/agents/claim", {
            method: "POST",
            actorType: "agent",
            agentId: ag1,
            body: { projectId: proj.id, agentId: ag1 },
          })
        )
      ).json()) as { claimed: boolean; task: TaskDTO };
      expect(cA.task.id).toBe(tA.id);

      // ag1 tries direct PATCH on tC to in_progress (even with force: true as agent!) -> 409 WIP_LIMIT_EXCEEDED
      const agentForceWipRes = await updateTask(
        makeRequest(`/api/tasks/${tC.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag1,
          body: {
            status: "in_progress",
            assignedAgentId: ag1,
            force: true,
          },
        }),
        routeParams(tC.id)
      );
      expect(agentForceWipRes.status).toBe(409);
      expect(((await agentForceWipRes.json()) as ApiErrorResponse).code).toBe(
        "WIP_LIMIT_EXCEEDED"
      );

      // ag2 tries direct PATCH on colliding tB (even with force: true as agent!) -> 409 FILE_COLLISION
      const agentForceColRes = await updateTask(
        makeRequest(`/api/tasks/${tB.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag2,
          body: {
            status: "in_progress",
            assignedAgentId: ag2,
            force: true,
          },
        }),
        routeParams(tB.id)
      );
      expect(agentForceColRes.status).toBe(409);
      const colErr = (await agentForceColRes.json()) as ApiErrorResponse;
      expect(colErr.code).toBe("FILE_COLLISION");

      // ag2 calls claim -> must automatically SKIP colliding tB and claim non-colliding tC!
      const c2Res = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag2,
          body: { projectId: proj.id, agentId: ag2 },
        })
      );
      const c2Data = (await c2Res.json()) as {
        claimed: boolean;
        task: TaskDTO | null;
        skippedDueToCollision: Array<{ taskId: string; code: string }>;
      };
      expect(c2Data.claimed).toBe(true);
      expect(c2Data.task?.id).toBe(tC.id);
      expect(c2Data.skippedDueToCollision).toHaveLength(1);
      expect(c2Data.skippedDueToCollision[0].taskId).toBe(tB.id);

      // Human override (actorType: 'human', force: true) CAN move colliding tB to in_progress assigned to ag2 (bypassing BOTH WIP and file collision)
      const humanForceRes = await updateTask(
        makeRequest(`/api/tasks/${tB.id}`, {
          method: "PATCH",
          actorType: "human",
          actorId: "pm-override",
          body: {
            status: "in_progress",
            assignedAgentId: ag2,
            force: true,
          },
        }),
        routeParams(tB.id)
      );
      expect(humanForceRes.status).toBe(200);
      const { task: forcedB } = (await humanForceRes.json()) as { task: TaskDTO };
      expect(forcedB.status).toBe("in_progress");
      expect(forcedB.assignedAgentId).toBe(ag2);

      // Release ag2 to 'backlog' with reason -> releases both tB and tC, sets agent idle
      const relRes = await releaseAgent(
        makeRequest(`/api/agents/${ag2}/release`, {
          method: "POST",
          actorType: "human",
          actorId: "pm-ops",
          body: {
            targetStatus: "backlog",
            reason: "Agent stalled during audit",
          },
        }),
        routeParams(ag2)
      );
      expect(relRes.status).toBe(200);
      const relData = (await relRes.json()) as {
        agent: AgentDTO;
        releasedTasks: TaskDTO[];
      };
      expect(relData.agent.status).toBe("idle");
      expect(relData.agent.currentTaskId).toBeNull();
      expect(relData.releasedTasks).toHaveLength(2);
      for (const rt of relData.releasedTasks) {
        expect(rt.status).toBe("backlog");
        expect(rt.assignedAgentId).toBeNull();
        expect(rt.handoffNotes).toContain("Agent stalled during audit");
      }

      // Releasing an already-idle agent with empty body succeeds with releasedTasks: []
      const relEmptyRes = await releaseAgent(
        makeRequest(`/api/agents/${ag2}/release`, {
          method: "POST",
          actorType: "human",
        }),
        routeParams(ag2)
      );
      expect(relEmptyRes.status).toBe(200);
      const relEmptyData = (await relEmptyRes.json()) as {
        releasedTasks: TaskDTO[];
      };
      expect(relEmptyData.releasedTasks).toEqual([]);

      // Releasing nonexistent agent -> 404 AGENT_NOT_FOUND
      const relMissingRes = await releaseAgent(
        makeRequest(`/api/agents/no-such-agent-${RUN_TAG}/release`, {
          method: "POST",
        }),
        routeParams(`no-such-agent-${RUN_TAG}`)
      );
      expect(relMissingRes.status).toBe(404);
      expect(((await relMissingRes.json()) as ApiErrorResponse).code).toBe(
        "AGENT_NOT_FOUND"
      );

      // Verify wipLimitPerAgent: 2 allows an agent to claim 2 tasks simultaneously
      const projWip2 = await createIsolatedProject({
        slug: `uc-domain-c-wip2-${RUN_TAG}`,
        wipLimitPerAgent: 2,
      });
      const agWip2 = makeAgentId("c-wip2");
      await createTasks(
        makeRequest("/api/tasks", {
          method: "POST",
          body: {
            projectId: projWip2.id,
            tasks: [
              { title: "W1", status: "ready", targetFiles: ["a.ts"], acceptanceCriteria: ["1"] },
              { title: "W2", status: "ready", targetFiles: ["b.ts"], acceptanceCriteria: ["1"] },
              { title: "W3", status: "ready", targetFiles: ["c.ts"], acceptanceCriteria: ["1"] },
            ],
          },
        })
      );
      const w1 = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: agWip2,
          body: { projectId: projWip2.id, agentId: agWip2 },
        })
      );
      const w2 = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: agWip2,
          body: { projectId: projWip2.id, agentId: agWip2 },
        })
      );
      const w3 = await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: agWip2,
          body: { projectId: projWip2.id, agentId: agWip2 },
        })
      );
      expect(w1.status).toBe(200);
      expect(w2.status).toBe(200);
      expect(w3.status).toBe(409);
    });
  });

  // =========================================================================
  // DOMAIN D — Progreso, Bloqueos Human-in-the-Loop y Cierre DoD
  // =========================================================================
  describe("Domain D — Progress, Human-in-the-Loop Blocks & DoD Closure", () => {
    it("UC-22, UC-23, UC-24 & UC-25: exercises progress updates (id, index, criteriaUpdates, normalized filesTouched dedup, logNote+handoffNote), block guard, and resolve-block (ready & in_progress)", async () => {
      const proj = await createIsolatedProject({
        slug: `uc-domain-d-prog-${RUN_TAG}`,
      });
      const ag = makeAgentId("d-worker");

      const { task } = (await (
        await createTasks(
          makeRequest("/api/tasks", {
            method: "POST",
            body: {
              projectId: proj.id,
              title: "Progress & Block Lifecycle Task",
              status: "ready",
              acceptanceCriteria: ["C0", "C1", "C2"],
            },
          })
        )
      ).json()) as { task: TaskDTO };

      await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag,
          body: { projectId: proj.id, agentId: ag },
        })
      );

      // Empty progress payload -> 422 VALIDATION_ERROR
      const emptyProgRes = await updateTaskProgress(
        makeRequest(`/api/tasks/${task.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: {},
        }),
        routeParams(task.id)
      );
      expect(emptyProgRes.status).toBe(422);

      // Invalid criterionId -> 422 CRITERION_NOT_FOUND
      const badIdRes = await updateTaskProgress(
        makeRequest(`/api/tasks/${task.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { criterionId: "ac_nonexistent", done: true },
        }),
        routeParams(task.id)
      );
      expect(badIdRes.status).toBe(422);
      expect(((await badIdRes.json()) as ApiErrorResponse).code).toBe(
        "CRITERION_NOT_FOUND"
      );

      // Out-of-range criterionIndex -> 422 CRITERION_INDEX_OUT_OF_RANGE
      const badIdxRes = await updateTaskProgress(
        makeRequest(`/api/tasks/${task.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { criterionIndex: 99, done: true },
        }),
        routeParams(task.id)
      );
      expect(badIdxRes.status).toBe(422);
      expect(((await badIdxRes.json()) as ApiErrorResponse).code).toBe(
        "CRITERION_INDEX_OUT_OF_RANGE"
      );

      // Multiple criteriaUpdates + normalized filesTouched dedup + both logNote & handoffNote
      const multiProgRes = await updateTaskProgress(
        makeRequest(`/api/tasks/${task.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: {
            criteriaUpdates: [
              { id: task.acceptanceCriteria[0].id, done: true },
              { index: 1, done: true },
            ],
            filesTouched: [
              "src/foo/bar.ts",
              "./src/foo/bar.ts",
              "src\\foo\\bar.ts",
              "src/foo/baz.ts",
            ],
            logNote: "Finished C0 and C1",
            handoffNote: "Watch out for edge case X",
          },
        }),
        routeParams(task.id)
      );
      expect(multiProgRes.status).toBe(200);
      const multiProg = (await multiProgRes.json()) as {
        task: TaskDTO;
        progress: { completed: number; total: number };
      };
      expect(multiProg.progress).toEqual({ completed: 2, total: 3 });
      expect(multiProg.task.filesTouched).toEqual([
        "src/foo/bar.ts",
        "src/foo/baz.ts",
      ]);
      expect(multiProg.task.handoffNotes).toContain("Finished C0 and C1");
      expect(multiProg.task.handoffNotes).toContain("Watch out for edge case X");

      // resolve-block on a non-blocked task -> 409 TASK_NOT_BLOCKED
      const notBlockedRes = await resolveTaskBlock(
        makeRequest(`/api/tasks/${task.id}/resolve-block`, {
          method: "POST",
          actorType: "human",
          body: { humanAnswer: "Premature answer" },
        }),
        routeParams(task.id)
      );
      expect(notBlockedRes.status).toBe(409);
      expect(((await notBlockedRes.json()) as ApiErrorResponse).code).toBe(
        "TASK_NOT_BLOCKED"
      );

      // Block without question -> 422 BLOCKER_QUESTION_REQUIRED
      const emptyBlockRes = await updateTask(
        makeRequest(`/api/tasks/${task.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "blocked", blockerQuestion: "   " },
        }),
        routeParams(task.id)
      );
      expect(emptyBlockRes.status).toBe(422);
      expect(((await emptyBlockRes.json()) as ApiErrorResponse).code).toBe(
        "BLOCKER_QUESTION_REQUIRED"
      );

      // Block with valid question -> frees agent currentTaskId
      const blockRes = await updateTask(
        makeRequest(`/api/tasks/${task.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: {
            status: "blocked",
            blockerQuestion: "Use Redis or Postgres advisory lock?",
          },
        }),
        routeParams(task.id)
      );
      expect(blockRes.status).toBe(200);
      const [agAfterBlock] = await db
        .select()
        .from(agents)
        .where(eq(agents.id, ag));
      expect(agAfterBlock.status).toBe("idle");
      expect(agAfterBlock.currentTaskId).toBeNull();

      // Resolve-block with targetStatus: "in_progress" -> resumes same agent as working!
      const resolveInProgRes = await resolveTaskBlock(
        makeRequest(`/api/tasks/${task.id}/resolve-block`, {
          method: "POST",
          actorType: "human",
          actorId: "tech-lead",
          body: {
            humanAnswer: "Use Postgres advisory lock.",
            targetStatus: "in_progress",
            handoffNote: "No extra infra needed",
          },
        }),
        routeParams(task.id)
      );
      expect(resolveInProgRes.status).toBe(200);
      const resolvedInProg = (await resolveInProgRes.json()) as {
        task: TaskDTO;
      };
      expect(resolvedInProg.task.status).toBe("in_progress");
      expect(resolvedInProg.task.assignedAgentId).toBe(ag);
      expect(resolvedInProg.task.blockerQuestion).toBeNull();
      expect(resolvedInProg.task.humanAnswer).toBe(
        "Use Postgres advisory lock."
      );
      const [agResumed] = await db
        .select()
        .from(agents)
        .where(eq(agents.id, ag));
      expect(agResumed.status).toBe("working");
      expect(agResumed.currentTaskId).toBe(task.id);
    });

    it("UC-26, UC-27 & UC-28: enforces DoD, prevents agent self-approve & requiresHumanReview tampering (403), supports human reject (-> ready + feedback) & approve (-> done + unblock dependent)", async () => {
      const proj = await createIsolatedProject({
        slug: `uc-domain-d-dod-${RUN_TAG}`,
      });
      const ag = makeAgentId("d-dod");

      const { tasks: [tReview, tAuto, tDep] } = (await (
        await createTasks(
          makeRequest("/api/tasks", {
            method: "POST",
            body: {
              projectId: proj.id,
              tasks: [
                {
                  tempId: "rev",
                  title: "Needs human review",
                  status: "ready",
                  priority: "critical",
                  requiresHumanReview: true,
                  acceptanceCriteria: ["Build feature"],
                },
                {
                  tempId: "auto",
                  title: "Auto-closeable task",
                  status: "ready",
                  priority: "high",
                  requiresHumanReview: false,
                  acceptanceCriteria: ["Run script"],
                },
                {
                  tempId: "dep",
                  title: "Depends on rev",
                  status: "ready",
                  priority: "critical",
                  dependsOnTempIds: ["rev"],
                  acceptanceCriteria: ["Follow up"],
                },
              ],
            },
          })
        )
      ).json()) as { tasks: TaskDTO[] };

      // Claim tReview
      await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag,
          body: { projectId: proj.id, agentId: ag },
        })
      );

      // Incomplete criteria -> 409 DOD_INCOMPLETE_CRITERIA
      const dodIncRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "review", completionSummary: "Trying early" },
        }),
        routeParams(tReview.id)
      );
      expect(dodIncRes.status).toBe(409);
      expect(((await dodIncRes.json()) as ApiErrorResponse).code).toBe(
        "DOD_INCOMPLETE_CRITERIA"
      );

      // Mark criterion done
      await updateTaskProgress(
        makeRequest(`/api/tasks/${tReview.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { criterionIndex: 0, done: true },
        }),
        routeParams(tReview.id)
      );

      // Missing completionSummary -> 409 DOD_MISSING_SUMMARY
      const dodSumRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "review" },
        }),
        routeParams(tReview.id)
      );
      expect(dodSumRes.status).toBe(409);
      expect(((await dodSumRes.json()) as ApiErrorResponse).code).toBe(
        "DOD_MISSING_SUMMARY"
      );

      // Agent tampering attempt: trying to disable requiresHumanReview=false -> 403 HUMAN_REVIEW_REQUIRED
      const tamperRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: {
            requiresHumanReview: false,
            status: "done",
            completionSummary: "Trying to bypass human review",
          },
        }),
        routeParams(tReview.id)
      );
      expect(tamperRes.status).toBe(403);
      expect(((await tamperRes.json()) as ApiErrorResponse).code).toBe(
        "HUMAN_REVIEW_REQUIRED"
      );

      // Direct done with requiresHumanReview=true -> 409 HUMAN_REVIEW_REQUIRED
      const directDoneRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "done", completionSummary: "Done v1" },
        }),
        routeParams(tReview.id)
      );
      expect(directDoneRes.status).toBe(409);
      expect(((await directDoneRes.json()) as ApiErrorResponse).code).toBe(
        "HUMAN_REVIEW_REQUIRED"
      );

      // Submit to review -> 200
      const toRevRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "review", completionSummary: "Done v1" },
        }),
        routeParams(tReview.id)
      );
      expect(toRevRes.status).toBe(200);

      // Agent self-approve -> 403 HUMAN_REVIEW_REQUIRED
      const selfAppRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { reviewAction: "approve" },
        }),
        routeParams(tReview.id)
      );
      expect(selfAppRes.status).toBe(403);

      // Human REJECTS -> returns to ready, clears assignedAgentId, appends [Review Feedback]
      const rejectRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "human",
          actorId: "pm-reviewer",
          body: {
            reviewAction: "reject",
            reviewFeedback: "Please add error handling tests.",
          },
        }),
        routeParams(tReview.id)
      );
      expect(rejectRes.status).toBe(200);
      const { task: rejected } = (await rejectRes.json()) as { task: TaskDTO };
      expect(rejected.status).toBe("ready");
      expect(rejected.assignedAgentId).toBeNull();
      expect(rejected.handoffNotes).toContain(
        "[Review Feedback] Please add error handling tests."
      );

      // Agent re-claims tReview, re-submits to review, and human APPROVES -> done!
      await claimNextTaskRoute(
        makeRequest("/api/agents/claim", {
          method: "POST",
          actorType: "agent",
          agentId: ag,
          body: { projectId: proj.id, agentId: ag },
        })
      );
      await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "review", completionSummary: "Added error handling tests." },
        }),
        routeParams(tReview.id)
      );
      const approveRes = await updateTask(
        makeRequest(`/api/tasks/${tReview.id}`, {
          method: "PATCH",
          actorType: "human",
          actorId: "pm-reviewer",
          body: {
            reviewAction: "approve",
            reviewFeedback: "LGTM!",
          },
        }),
        routeParams(tReview.id)
      );
      expect(approveRes.status).toBe(200);
      const { task: approved } = (await approveRes.json()) as { task: TaskDTO };
      expect(approved.status).toBe("done");
      expect(approved.handoffNotes).toContain("[Human Approved] LGTM!");

      // Dependent tDep is now unblocked and claimable (priority critical > tAuto high)
      const depClaim = (await (
        await claimNextTaskRoute(
          makeRequest("/api/agents/claim", {
            method: "POST",
            actorType: "agent",
            agentId: ag,
            body: { projectId: proj.id, agentId: ag },
          })
        )
      ).json()) as { claimed: boolean; task: TaskDTO | null };
      expect(depClaim.claimed).toBe(true);
      expect(depClaim.task?.id).toBe(tDep.id);

      // Release tDep and verify tAuto (requiresHumanReview=false) CAN be closed directly to 'done' by agent
      await releaseAgent(
        makeRequest(`/api/agents/${ag}/release`, {
          method: "POST",
          body: { targetStatus: "backlog" },
        }),
        routeParams(ag)
      );
      const autoClaim = (await (
        await claimNextTaskRoute(
          makeRequest("/api/agents/claim", {
            method: "POST",
            actorType: "agent",
            agentId: ag,
            body: { projectId: proj.id, agentId: ag },
          })
        )
      ).json()) as { task: TaskDTO };
      expect(autoClaim.task.id).toBe(tAuto.id);

      await updateTaskProgress(
        makeRequest(`/api/tasks/${tAuto.id}/progress`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { criterionIndex: 0, done: true },
        }),
        routeParams(tAuto.id)
      );
      const autoDoneRes = await updateTask(
        makeRequest(`/api/tasks/${tAuto.id}`, {
          method: "PATCH",
          actorType: "agent",
          agentId: ag,
          body: { status: "done", completionSummary: "Script verified" },
        }),
        routeParams(tAuto.id)
      );
      expect(autoDoneRes.status).toBe(200);
      expect(((await autoDoneRes.json()) as { task: TaskDTO }).task.status).toBe(
        "done"
      );
    });
  });

  // =========================================================================
  // DOMAIN E — Servidor MCP (All 7 Tools + formatForLlm)
  // =========================================================================
  describe("Domain E — MCP Server (createKanbanMcpServer, 7 Tools & Error Formatting)", () => {
    let bridge: { baseUrl: string; close: () => Promise<void> };
    let mcpClient: Client;
    let mcpProject: ProjectDTO;
    let mcpAgent1: string;
    let mcpAgent2: string;

    beforeAll(async () => {
      bridge = await startInProcessApiBridge();
      mcpProject = await createIsolatedProject({
        name: "MCP Audit Project",
        slug: `uc-mcp-${RUN_TAG}`,
        wipLimitPerAgent: 1,
      });
      mcpAgent1 = makeAgentId("mcp-1");
      mcpAgent2 = makeAgentId("mcp-2");

      const apiClient = new KanbanApiClient(bridge.baseUrl);
      const mcpServer = createKanbanMcpServer(apiClient);
      mcpClient = new Client({
        name: "uc-audit-mcp-client",
        version: "1.0.0",
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await Promise.all([
        mcpServer.connect(serverTransport),
        mcpClient.connect(clientTransport),
      ]);
    });

    afterAll(async () => {
      await mcpClient.close();
      await bridge.close();
    });

    it("UC-29..UC-36: invokes all 7 MCP tools end-to-end including auto-routing to review and formatForLlm errors", async () => {
      // UC-29a: Tool discovery — exact 7 tools registered
      const toolsList = await mcpClient.listTools();
      const toolNames = toolsList.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "claim_next_task",
        "create_work_plan",
        "finish_task",
        "get_project_board",
        "register_agent",
        "report_task_progress",
        "request_human_help",
      ]);

      // UC-29b: Tool 1 — register_agent
      const reg1 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "register_agent",
          arguments: {
            agentId: mcpAgent1,
            name: "MCP Architect",
            role: "architect",
          },
        })) as never
      );
      expect(reg1.isError).toBe(false);
      expect((reg1.json?.agent as AgentDTO).id).toBe(mcpAgent1);

      const reg2 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "register_agent",
          arguments: {
            agentId: mcpAgent2,
            name: "MCP Coder",
            role: "developer",
          },
        })) as never
      );
      expect(reg2.isError).toBe(false);

      // UC-31: Tool 3 — create_work_plan (tempId, dependsOnTempIds, requiresHumanReview true/false, colliding targetFiles)
      const planRes = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "create_work_plan",
          arguments: {
            agentId: mcpAgent1,
            projectId: mcpProject.id,
            tasks: [
              {
                tempId: "m1",
                title: "MCP Review-Gated Task",
                type: "feature",
                status: "ready",
                priority: "critical",
                requiresHumanReview: true,
                targetFiles: ["src/mcp/shared.ts"],
                acceptanceCriteria: ["Spec A", "Spec B"],
              },
              {
                tempId: "m2",
                title: "MCP Auto-Done Task",
                type: "test",
                status: "ready",
                priority: "high",
                requiresHumanReview: false,
                targetFiles: ["src/mcp/independent.test.ts"],
                acceptanceCriteria: ["Test 1", "Test 2"],
              },
              {
                tempId: "m3",
                title: "MCP Colliding Task",
                type: "refactor",
                status: "ready",
                priority: "medium",
                requiresHumanReview: false,
                targetFiles: ["src/mcp/shared.ts"],
                dependsOnTempIds: ["m2"],
                acceptanceCriteria: ["Refactor shared"],
              },
            ],
          },
        })) as never
      );
      expect(planRes.isError).toBe(false);
      expect(planRes.json?.count).toBe(3);
      const createdTasks = planRes.json?.tasks as Array<{
        id: string;
        code: string;
        acceptanceCriteria: Array<{ id: string; label: string; done: boolean }>;
      }>;
      const [m1, m2, m3] = createdTasks;
      expect(m1.code).toBe("KAN-1");
      expect(m2.code).toBe("KAN-2");
      expect(m3.code).toBe("KAN-3");

      // UC-30: Tool 2 — get_project_board (by projectSlug)
      const boardRes = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "get_project_board",
          arguments: { projectSlug: mcpProject.slug },
        })) as never
      );
      expect(boardRes.isError).toBe(false);
      expect((boardRes.json?.countsByColumn as Record<string, number>).ready).toBe(3);
      expect(boardRes.json?.totalTasks).toBe(3);

      // UC-32: Tool 4 — claim_next_task (agent1 claims critical m1; agent2 claims test m2 via preferredTypes)
      const claim1 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "claim_next_task",
          arguments: {
            agentId: mcpAgent1,
            projectId: mcpProject.id,
          },
        })) as never
      );
      expect(claim1.isError).toBe(false);
      expect(claim1.json?.claimed).toBe(true);
      expect((claim1.json?.task as TaskDTO).id).toBe(m1.id);

      // UC-36a: formatForLlm error when agent1 exceeds WIP limit
      const wipErrRes = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "claim_next_task",
          arguments: {
            agentId: mcpAgent1,
            projectId: mcpProject.id,
          },
        })) as never
      );
      expect(wipErrRes.isError).toBe(true);
      expect(wipErrRes.text).toContain("Kanban API Error (HTTP 409)");
      expect(wipErrRes.text).toContain("Code: WIP_LIMIT_EXCEEDED");
      expect(wipErrRes.text).toContain("Actionable Hint:");

      const claim2 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "claim_next_task",
          arguments: {
            agentId: mcpAgent2,
            projectId: mcpProject.id,
            preferredTypes: ["test"],
          },
        })) as never
      );
      expect(claim2.isError).toBe(false);
      expect((claim2.json?.task as TaskDTO).id).toBe(m2.id);

      // UC-33: Tool 5 — report_task_progress (individual criterionId + criteriaUpdates batch)
      const prog1 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "report_task_progress",
          arguments: {
            agentId: mcpAgent1,
            taskId: m1.id,
            criterionId: m1.acceptanceCriteria[0].id,
            done: true,
            filesTouched: ["src/mcp/shared.ts"],
            logNote: "Completed Spec A via MCP",
          },
        })) as never
      );
      expect(prog1.isError).toBe(false);
      expect(prog1.json?.progress).toEqual({ completed: 1, total: 2 });

      // UC-34: Tool 6 — request_human_help (blocks m1, preserves prior handoffNotes, frees WIP slot)
      const helpRes = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "request_human_help",
          arguments: {
            agentId: mcpAgent1,
            taskId: m1.id,
            blockerQuestion: "Should Spec B expose a public constant?",
            handoffNote: "Spec A is already complete.",
          },
        })) as never
      );
      expect(helpRes.isError).toBe(false);
      expect((helpRes.json?.task as { status: string }).status).toBe("blocked");

      // Human resolves block via API so mcpAgent1 can re-claim and see humanAnswer alert
      await resolveTaskBlock(
        makeRequest(`/api/tasks/${m1.id}/resolve-block`, {
          method: "POST",
          actorType: "human",
          body: { humanAnswer: "Yes, export it from index.ts." },
        }),
        routeParams(m1.id)
      );

      const reclaim1 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "claim_next_task",
          arguments: {
            agentId: mcpAgent1,
            projectId: mcpProject.id,
          },
        })) as never
      );
      expect(reclaim1.isError).toBe(false);
      expect(reclaim1.json?.message).toContain("humanAnswer");
      expect((reclaim1.json?.task as TaskDTO).humanAnswer).toBe(
        "Yes, export it from index.ts."
      );

      // Finish remaining criterion on m1, then test UC-35a: finish_task AUTO-ROUTES to 'review' on HUMAN_REVIEW_REQUIRED!
      const prog1b = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "report_task_progress",
          arguments: {
            agentId: mcpAgent1,
            taskId: m1.id,
            criterionIndex: 1,
            done: true,
          },
        })) as never
      );
      expect(prog1b.isError).toBe(false);
      expect(prog1b.json?.message).toContain("call finish_task");

      const finishAutoRoute = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "finish_task",
          arguments: {
            agentId: mcpAgent1,
            taskId: m1.id,
            completionSummary: "Implemented Spec A & Spec B per human answer.",
          },
        })) as never
      );
      expect(finishAutoRoute.isError).toBe(false);
      expect(finishAutoRoute.json?.status).toBe("review");
      expect(finishAutoRoute.json?.awaitingHumanApproval).toBe(true);
      expect(finishAutoRoute.json?.autoRoutedToReview).toBe(true);

      // UC-35b: finish_task direct to 'done' on m2 (using criteriaUpdates batch in report_task_progress!)
      const prog2Batch = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "report_task_progress",
          arguments: {
            agentId: mcpAgent2,
            taskId: m2.id,
            criteriaUpdates: [
              { index: 0, done: true },
              { index: 1, done: true },
            ],
            filesTouched: ["src/mcp/independent.test.ts"],
            handoffNote: "Both test suites green",
          },
        })) as never
      );
      expect(prog2Batch.isError).toBe(false);
      expect(prog2Batch.json?.progress).toEqual({ completed: 2, total: 2 });

      const finishDirectDone = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "finish_task",
          arguments: {
            agentId: mcpAgent2,
            taskId: m2.id,
            completionSummary: "All independent tests verified.",
          },
        })) as never
      );
      expect(finishDirectDone.isError).toBe(false);
      expect(finishDirectDone.json?.status).toBe("done");
      expect(finishDirectDone.json?.awaitingHumanApproval).toBe(false);

      // UC-35c: finish_task with submitForReview: true on m3 (now unblocked because m2 is done)
      const claim3 = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "claim_next_task",
          arguments: {
            agentId: mcpAgent2,
            projectId: mcpProject.id,
          },
        })) as never
      );
      expect(claim3.json?.claimed).toBe(true);
      expect((claim3.json?.task as TaskDTO).id).toBe(m3.id);

      await mcpClient.callTool({
        name: "report_task_progress",
        arguments: {
          agentId: mcpAgent2,
          taskId: m3.id,
          criterionIndex: 0,
          done: true,
        },
      });
      const finishExplicitReview = parseMcpJsonResult(
        (await mcpClient.callTool({
          name: "finish_task",
          arguments: {
            agentId: mcpAgent2,
            taskId: m3.id,
            completionSummary: "Refactored shared helper.",
            submitForReview: true,
          },
        })) as never
      );
      expect(finishExplicitReview.isError).toBe(false);
      expect(finishExplicitReview.json?.status).toBe("review");
      expect(finishExplicitReview.json?.awaitingHumanApproval).toBe(true);

      // UC-36b: Verify KanbanApiError.formatForLlm() formats validation issues & NETWORK_UNREACHABLE
      const validationErr = new KanbanApiError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Request body failed schema validation.",
        llmHint: "Fix fields",
        issues: [{ path: "title", message: "Task title is required" }],
        details: { fieldCount: 1 },
      });
      const formatted = validationErr.formatForLlm();
      expect(formatted).toContain("Kanban API Error (HTTP 422)");
      expect(formatted).toContain("Validation Issues:");
      expect(formatted).toContain("title: Task title is required");
      expect(formatted).toContain("Details:");

      const deadClient = new KanbanApiClient("http://127.0.0.1:1");
      await expect(deadClient.getBoard()).rejects.toMatchObject({
        code: "NETWORK_UNREACHABLE",
        status: 0,
      });
    });
  });
});
