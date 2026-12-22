# Agentic Kanban — Local Human + Multi-Agent Control Center (MCP)

> 🇪🇸 **Documentación en Español:** [docs/readme-es.md](./docs/readme-es.md)

Local, zero-auth Kanban control center built with **Next.js (React + TypeScript)**, a **Middleware-Driven Backend**, **PostgreSQL 16 (Drizzle ORM)**, and an **MCP Server (`@modelcontextprotocol/sdk`)** designed to coordinate multiple AI coding agents in parallel while giving human developers real-time visibility and intervention controls.

---

## Requirements

- **Node.js** 20+ and **pnpm**
- **Docker Desktop** (for PostgreSQL 16 on `localhost:5432`)

---

## Quick Start

### Option A: Run Full Stack with Docker Compose (PostgreSQL + Web App)

Starts both PostgreSQL (`5432`) and the Next.js Web UI + API + SSE server (`3000`), automatically pushing the Drizzle schema on boot:

```bash
docker compose up -d --build
```

Open **`http://localhost:3000`** in your browser. *(Note: To run the local `stdio` MCP server from your host IDE/CLI against the Dockerized web app, run `pnpm install` once on the host so `tsx` and `@modelcontextprotocol/sdk` are available).*

### Option B: Local Development Mode (PostgreSQL in Docker + Hot Reload)

```bash
# 1. Install dependencies and (optionally) copy .env template
pnpm install
cp .env.example .env   # PowerShell: Copy-Item .env.example .env

# 2. Start only PostgreSQL 16 in Docker
pnpm db:up

# 3. Push Drizzle schema to PostgreSQL
pnpm db:push

# (Optional) Load demo seed data or reset the board from scratch
pnpm db:seed    # Seeds a demo project with 6 tasks across all columns
pnpm db:reset   # Resets to a clean empty project (0 tasks, 0 agents)

# 4. Start the Web UI + REST API + SSE stream at http://localhost:3000
pnpm dev
```

Open **`http://localhost:3000`** in your browser.

### Live Multi-Agent Simulation

With `pnpm dev` running and `http://localhost:3000` open in your browser, run in a second terminal:

```bash
pnpm mcp:demo
```

Watch in real time (via **Server-Sent Events**) as two concurrent agents (`neon-architect` and `neon-coder`) register, create a structured work plan, atomically claim tasks without colliding, check off acceptance criteria step-by-step, submit work to `Review`, and escalate a question to `Blocked`.

---

## Connecting Your AI Agents to Agentic Kanban

AI agents can communicate with the board in **two ways**: through the built-in **MCP Server** (recommended for IDE/CLI agents such as Antigravity, Claude Code, Cursor, Windsurf, Cline) or directly through the **HTTP REST API** (ideal for custom Python/TypeScript agents, LangGraph, CrewAI, or AutoGen).

> **Prerequisite:** Keep the web server running (`pnpm dev` or `pnpm start` at `http://localhost:3000`) and PostgreSQL up (`pnpm db:up`). Routing all agent calls through the HTTP backend guarantees every mutation passes through the guardrail middlewares and broadcasts live SSE events to your browser.

### Option 1: Connect via MCP Server (Recommended)

1. Register the MCP server in your AI client's MCP configuration (e.g. `.mcp.json`, `claude_desktop_config.json`, or IDE MCP settings).
   - When the agent runs **inside this repository**, use [`.mcp.json`](./.mcp.json):
     ```json
     {
       "mcpServers": {
         "agent-kanban": {
           "command": "npx",
           "args": ["tsx", "mcp/server.ts"],
           "env": {
             "KANBAN_API_URL": "http://localhost:3000"
           }
         }
       }
     }
     ```
   - When your agents work **in any other repository on your machine**, point to the absolute path where you cloned `agentic-kanban`:
     ```json
     {
       "mcpServers": {
         "agent-kanban": {
           "command": "/path/to/agentic-kanban/node_modules/.bin/tsx",
           "args": ["/path/to/agentic-kanban/mcp/server.ts"],
           "env": {
             "KANBAN_API_URL": "http://localhost:3000"
           }
         }
       }
     }
     ```
     *(On Windows, use `C:/path/to/agentic-kanban/node_modules/.bin/tsx.cmd`).*

2. **Available MCP Tools (`mcp/server.ts`):**
   | Tool | Purpose |
   | :--- | :--- |
   | `register_agent` | Registers the agent identity (`agentId`, `name`, `role`) and sends a heartbeat. |
   | `get_project_board` | Returns a token-efficient board snapshot (column counts, active agents, blockers, and `ready` tasks). |
   | `create_work_plan` | Creates single tasks or batch plans with `acceptanceCriteria`, `targetFiles`, and dependencies (`tempId` / `KAN-X` codes). |
   | `claim_next_task` | Atomically claims (`FOR UPDATE SKIP LOCKED`) the highest-priority `ready` task with satisfied dependencies and no file collisions. |
   | `report_task_progress` | Checks off acceptance criteria, logs `filesTouched`, and streams live progress notes to the UI. |
   | `request_human_help` | Moves a task to `blocked` with a `blockerQuestion` for the human and frees the agent's WIP slot. |
   | `finish_task` | Enforces *Definition of Done* and moves the task to `done` (or `review` when `requiresHumanReview = true`). |

3. **Recommended System Prompt / Instructions for Your Agent:**
   ```markdown
   Use the `agent-kanban` MCP tools with a stable `agentId` to manage your engineering workflow:
   1. Register yourself with `register_agent` and inspect current state via `get_project_board`.
   2. When planning a feature, break it down with `create_work_plan` including verifiable `acceptanceCriteria`, `targetFiles`, and dependencies.
   3. Claim one task at a time using `claim_next_task`. If the task contains a `humanAnswer`, follow it.
   4. As you implement changes, check off completed criteria and report modified paths with `report_task_progress`.
   5. If you hit an architectural ambiguity or external blocker, call `request_human_help` instead of guessing.
   6. Once all acceptance criteria are checked off, close the task with `finish_task` and a concise `completionSummary`.
   ```

### Option 2: Direct HTTP REST API (Custom Agents & Frameworks)

Any custom script or multi-agent framework can call `http://localhost:3000/api/...` directly by sending agent identity headers (which enforce guardrails and update agent heartbeats automatically):

```http
Content-Type: application/json
x-actor-type: agent
x-agent-id: python-worker-1
x-agent-name: Python Worker
x-agent-role: backend
```

Key endpoints:
- `POST /api/agents` — Register or update an agent.
- `GET /api/board` — Fetch the full board snapshot.
- `POST /api/tasks` — Create a single task or a batch `{"tasks": [...]}` with dependencies.
- `POST /api/agents/claim` — Atomically claim the next eligible `ready` task.
- `PATCH /api/tasks/:id/progress` — Update criteria (`criterionId` or `criterionIndex`), `filesTouched`, and progress notes.
- `PATCH /api/tasks/:id` — Block (`{"status": "blocked", "blockerQuestion": "..."}`) or finish (`{"status": "done", "completionSummary": "..."}`).

---

## Backend Middlewares & Guardrails (`src/server/middlewares/`)

- **`actorContextMiddleware`:** Distinguishes `human` vs `agent` requests and automatically upserts `lastHeartbeatAt` in PostgreSQL.
- **`zodValidator`:** Strict schema validation returning actionable `llmHint` payloads (HTTP `422`) so agents can self-correct.
- **`wipLimitGuard`:** Prevents an agent from exceeding the project's per-agent WIP limit (`wipLimitPerAgent`, default `1`).
- **`fileCollisionGuard`:** Blocks concurrent agents from working on overlapping `targetFiles` / `filesTouched`.
- **`stateTransitionGuard`:** Enforces a non-empty `blockerQuestion` when blocking a task and manages clean unblocking.
- **`dodGuard` (*Definition of Done*):** Rejects closing or submitting tasks with unchecked acceptance criteria or missing `completionSummary`, and enforces human approval when `requiresHumanReview = true`.
- **`auditStream`:** Persists every mutation to `task_events` and broadcasts real-time updates over SSE (`/api/events/stream`).

---

## Automated Tests & Production Build

```bash
# Run multi-agent concurrency and guardrail integration tests (Vitest + PostgreSQL)
pnpm test

# Build for production
pnpm build
```
