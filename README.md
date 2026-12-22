# Agent Kanban — Centro de Control Local Humano + Multi-Agente (MCP)

Plataforma Kanban local sin autenticación construida con **Next.js (React + TypeScript)**, **Backend con Pipeline de Middlewares**, **PostgreSQL 16 (Drizzle ORM)** y **Servidor MCP (`@modelcontextprotocol/sdk`)** para coordinar múltiples agentes de IA en paralelo mientras supervisas e intervienes en tiempo real.

---

## Requisitos

- **Node.js** 20+ y **pnpm**
- **Docker Desktop** (para PostgreSQL 16 en `localhost:5432`)

---

## Inicio Rápido

```powershell
# 1. (Opcional) Crear .env desde la plantilla
Copy-Item .env.example .env

# 2. Levantar PostgreSQL 16 en Docker
pnpm db:up

# 3. Sincronizar esquema Drizzle y cargar proyecto semilla
pnpm db:push
pnpm db:seed

# 4. Iniciar la aplicación web + API + SSE en http://localhost:3000
pnpm dev
```

Abre **`http://localhost:3000`** en tu navegador.

### Probar Simulación Multi-Agente en Vivo

Con `pnpm dev` corriendo y el navegador abierto en `http://localhost:3000`, abre otra terminal y ejecuta:

```powershell
pnpm mcp:demo
```

Verás en tiempo real (vía **Server-Sent Events**) cómo dos agentes (`neon-architect` y `neon-coder`) se registran, crean un plan de trabajo, reclaman tareas sin pisarse, marcan criterios de aceptación paso a paso, envían una entrega a `En Revisión` y plantean una consulta en `Bloqueadas`.

---

## Conectar Agentes de IA al Servidor MCP

El archivo [`.mcp.json`](./.mcp.json) en la raíz ya incluye la configuración estándar por `stdio`:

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

> **Nota:** Asegúrate de tener `pnpm dev` (o `pnpm start`) activo en `http://localhost:3000` para que todas las llamadas MCP pasen por los middlewares del backend y emitan eventos SSE en vivo hacia tu navegador.

### Herramientas MCP Disponibles (`mcp/server.ts`)

1. `register_agent` — Registra identidad, nombre y rol del agente.
2. `get_project_board` — Devuelve resumen compacto del estado del tablero, agentes y bloqueos.
3. `create_work_plan` — Crea tareas individuales o lotes con `acceptanceCriteria`, `targetFiles` y dependencias (`CU-01`).
4. `claim_next_task` — Reclama atómicamente (`FOR UPDATE SKIP LOCKED`) la siguiente tarea `ready` desbloqueada y sin colisión de archivos (`CU-02`).
5. `report_task_progress` — Marca criterios de aceptación, registra `filesTouched` y emite logs en vivo (`CU-03`).
6. `request_human_help` — Mueve la tarea a `blocked` con `blockerQuestion` para intervención humana (`CU-04`).
7. `finish_task` — Valida *Definition of Done* y mueve a `review` o `done` (`CU-05`).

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
