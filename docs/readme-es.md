# Agentic Kanban — Centro de Control Local Humano + Multi-Agente (MCP)

> 🇬🇧 **English version:** [README.md](../README.md)

Plataforma Kanban local sin autenticación construida con **Next.js (React + TypeScript)**, **Backend con Pipeline de Middlewares**, **PostgreSQL 16 (Drizzle ORM)** y **Servidor MCP (`@modelcontextprotocol/sdk`)** para coordinar múltiples agentes de IA en paralelo mientras supervisas e intervienes en tiempo real.

---

## Requisitos

- **Node.js** 20+ y **pnpm**
- **Docker Desktop** (para PostgreSQL 16 en `localhost:5432`)

---

## Inicio Rápido

### Opción A: Levantar Todo con Docker Compose (PostgreSQL + App Web/Backend)

Levanta tanto PostgreSQL (`5432`) como la App Web Next.js + API + SSE (`3000`), sincronizando automáticamente el esquema Drizzle al iniciar:

```powershell
docker compose up -d --build
```

Abre **`http://localhost:3000`** en tu navegador. *(Nota: Para conectar el servidor MCP por `stdio` desde tu IDE/CLI local hacia la app en Docker, ejecuta `pnpm install` una vez en tu máquina para tener `tsx` disponible).*

### Opción B: Modo Desarrollo Local (PostgreSQL en Docker + Hot Reload)

```powershell
# 1. Instalar dependencias y (opcional) crear .env desde la plantilla
pnpm install
Copy-Item .env.example .env

# 2. Levantar solo PostgreSQL 16 en Docker
pnpm db:up

# 3. Sincronizar esquema Drizzle
pnpm db:push

# (Opcional) Cargar datos de demostración o limpiar el tablero desde cero
pnpm db:seed    # Carga un proyecto demo con 6 tareas
pnpm db:reset   # Deja el tablero completamente limpio (0 tareas, 0 agentes)

# 4. Iniciar la aplicación web + API + SSE en http://localhost:3000
pnpm dev
```

Abre **`http://localhost:3000`** en tu navegador.

### Simulación Multi-Agente en Vivo

Con `pnpm dev` corriendo y el navegador abierto en `http://localhost:3000`, abre otra terminal y ejecuta:

```powershell
pnpm mcp:demo
```

Verás en tiempo real (vía **Server-Sent Events**) cómo dos agentes (`neon-architect` y `neon-coder`) se registran, crean un plan de trabajo, reclaman tareas sin pisarse, marcan criterios de aceptación paso a paso, envían una entrega a `En Revisión` y plantean una consulta en `Bloqueadas`.

---

## Cómo Hacer que tus Agentes de IA se Comuniquen con Agentic Kanban

Tus agentes pueden comunicarse con el tablero de **dos formas**: mediante el **Servidor MCP incluido** (ideal para asistentes como Antigravity, Claude Code, Cursor, Windsurf, Cline) o mediante la **API REST HTTP** (ideal para agentes propios en Python/TypeScript, LangGraph, CrewAI o AutoGen).

> **Requisito previo:** Mantén el servidor web encendido (`pnpm dev` o `pnpm start` en `http://localhost:3000`) y PostgreSQL arriba (`pnpm db:up`). Todas las acciones de los agentes pasan por el backend HTTP para ejecutar los middlewares (*guardrails*) y transmitir cambios en vivo al navegador por SSE.

### Opción 1: Conexión vía Servidor MCP (Recomendada)

1. Registra el servidor MCP en la configuración de tu cliente de IA (por ejemplo `.mcp.json`, `claude_desktop_config.json` o ajustes MCP del IDE).
   - Si el agente trabaja **dentro de este repositorio**, basta con [`.mcp.json`](../.mcp.json):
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
   - Si tus agentes trabajan **en cualquier otro repositorio de tu máquina**, apunta con rutas absolutas hacia donde clonaste `agentic-kanban`:
     ```json
     {
       "mcpServers": {
         "agent-kanban": {
           "command": "C:/ruta/a/agentic-kanban/node_modules/.bin/tsx.cmd",
           "args": ["C:/ruta/a/agentic-kanban/mcp/server.ts"],
           "env": {
             "KANBAN_API_URL": "http://localhost:3000"
           }
         }
       }
     }
     ```
     *(En macOS / Linux usa `/ruta/a/agentic-kanban/node_modules/.bin/tsx`).*

2. **Herramientas MCP que recibe el agente (`mcp/server.ts`):**
   | Herramienta | Propósito |
   | :--- | :--- |
   | `register_agent` | Registra la identidad del agente (`agentId`, `name`, `role`) y envía *heartbeat*. |
   | `get_project_board` | Consulta el resumen compacto del tablero (conteo por columna, agentes activos, bloqueos y tareas `ready`). |
   | `create_work_plan` | Crea tareas individuales o planes en lote con `acceptanceCriteria`, `targetFiles` y dependencias (`tempId` / códigos `KAN-X`). |
   | `claim_next_task` | Reclama atómicamente (`FOR UPDATE SKIP LOCKED`) la siguiente tarea `ready` sin dependencias pendientes ni colisión de archivos. |
   | `report_task_progress` | Marca criterios de aceptación completados, registra `filesTouched` y envía notas de avance en tiempo real. |
   | `request_human_help` | Mueve la tarea a `blocked` con una `blockerQuestion` para el humano y libera el cupo WIP del agente. |
   | `finish_task` | Valida *Definition of Done* y cierra la tarea en `done` (o la envía a `review` si `requiresHumanReview = true`). |

3. **Prompt sugerido para darle instrucciones a tu Agente:**
   ```markdown
   Usa las herramientas MCP de `agent-kanban` con un `agentId` fijo para gestionar tu trabajo:
   1. Regístrate con `register_agent` y revisa el estado actual con `get_project_board`.
   2. Si necesitas planificar un requerimiento, divídelo con `create_work_plan` definiendo `acceptanceCriteria` verificables, `targetFiles` y dependencias.
   3. Toma una sola tarea a la vez con `claim_next_task`. Si incluye `humanAnswer`, aplícala.
   4. A medida que avances, marca cada check y reporta archivos modificados con `report_task_progress`.
   5. Si tienes una duda de diseño o bloqueo, usa `request_human_help` en lugar de adivinar.
   6. Al completar todos los criterios, cierra la tarea con `finish_task` incluyendo un `completionSummary` claro.
   ```

### Opción 2: Conexión Directa por API REST HTTP (Agentes Custom / Scripts)

Cualquier script o framework de agentes puede comunicarse directamente con `http://localhost:3000/api/...` enviando las cabeceras de identidad de agente (que activan los guardrails y actualizan su *heartbeat* automáticamente):

```http
Content-Type: application/json
x-actor-type: agent
x-agent-id: python-worker-1
x-agent-name: Python Worker
x-agent-role: backend
```

Endpoints principales:
- `POST /api/agents` — Registrar agente.
- `GET /api/board` — Obtener snapshot completo del tablero.
- `POST /api/tasks` — Crear una tarea o lote `{"tasks": [...]}` con dependencias.
- `POST /api/agents/claim` — Reclamar atómicamente la siguiente tarea `ready` elegible.
- `PATCH /api/tasks/:id/progress` — Marcar criterios (`criterionId` o `criterionIndex`), reportar `filesTouched` y notas.
- `PATCH /api/tasks/:id` — Bloquear (`{"status": "blocked", "blockerQuestion": "..."}`) o finalizar (`{"status": "done", "completionSummary": "..."}`).

---

## Middlewares y Guardrails del Backend (`src/server/middlewares/`)

- **`actorContextMiddleware`:** Identifica `human` vs `agent` y actualiza automáticamente `lastHeartbeatAt` del agente en PostgreSQL.
- **`zodValidator`:** Validación estricta con mensajes `llmHint` accionables (HTTP `422`) para autocorrección de agentes.
- **`wipLimitGuard`:** Impide que un agente exceda el límite WIP por agente (`wipLimitPerAgent`, por defecto `1`).
- **`fileCollisionGuard`:** Evita que dos agentes trabajen simultáneamente sobre los mismos `targetFiles` / `filesTouched`.
- **`stateTransitionGuard`:** Exige `blockerQuestion` al bloquear y gestiona liberación/desbloqueo limpio.
- **`dodGuard` (*Definition of Done*):** Impide cerrar o enviar a revisión tareas con criterios pendientes o sin `completionSummary`, y exige aprobación humana cuando `requiresHumanReview = true`.
- **`auditStream`:** Registra toda mutación en `task_events` y notifica en tiempo real vía SSE (`/api/events/stream`).

---

## Pruebas Automatizadas y Build

```powershell
# Ejecutar suite de integración multi-agente y guardrails (Vitest + PostgreSQL)
pnpm test

# Compilar build de producción
pnpm build
```
