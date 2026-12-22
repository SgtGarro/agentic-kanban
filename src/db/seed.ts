import "dotenv/config";
import { eq } from "drizzle-orm";
import { db, pool } from "./index";
import {
  agents,
  projects,
  taskDependencies,
  taskEvents,
  tasks,
} from "./schema";

async function seed() {
  console.log("Seeding Agent Kanban database...");

  const existingProject = await db
    .select()
    .from(projects)
    .where(eq(projects.slug, "core-platform"))
    .limit(1);

  if (existingProject.length > 0) {
    console.log(
      `Seed already applied: project '${existingProject[0].name}' (${existingProject[0].id}) exists. Skipping.`
    );
    return;
  }

  const [project] = await db
    .insert(projects)
    .values({
      name: "Core Platform",
      slug: "core-platform",
      repoPath: "C:/Developer/kanban",
      wipLimitPerAgent: 1,
    })
    .returning();

  const now = new Date();
  const thirtySecondsAgo = new Date(now.getTime() - 30_000);
  const fiveMinutesAgo = new Date(now.getTime() - 300_000);

  await db
    .insert(agents)
    .values([
      {
        id: "agent-backend-1",
        name: "Neon Backend",
        role: "backend-engineer",
        status: "working",
        lastHeartbeatAt: thirtySecondsAgo,
      },
      {
        id: "agent-frontend-1",
        name: "Neon Frontend",
        role: "frontend-engineer",
        status: "idle",
        lastHeartbeatAt: fiveMinutesAgo,
      },
    ])
    .onConflictDoNothing();

  const [task1, task2, task3, task4, task5, task6] = await db
    .insert(tasks)
    .values([
      {
        projectId: project.id,
        code: "KAN-1",
        title: "Definir esquema PostgreSQL y migraciones Drizzle",
        description:
          "Modelar tablas projects, agents, tasks, task_dependencies y task_events con índices de consulta y enums tipados.",
        type: "feature",
        status: "done",
        priority: "critical",
        position: 1000,
        assignedAgentId: "agent-backend-1",
        requiresHumanReview: false,
        acceptanceCriteria: [
          { id: "ac-1", label: "Definir tablas principales en src/db/schema.ts", done: true },
          { id: "ac-2", label: "Configurar pool singleton en src/db/index.ts", done: true },
          { id: "ac-3", label: "Sincronizar esquema con drizzle-kit push", done: true },
        ],
        targetFiles: ["src/db/schema.ts", "src/db/index.ts"],
        filesTouched: ["src/db/schema.ts", "src/db/index.ts"],
        completionSummary:
          "Esquema PostgreSQL completo con Drizzle ORM, índices compuestos y pool singleton verificado.",
      },
      {
        projectId: project.id,
        code: "KAN-2",
        title: "Implementar pipeline de middlewares y guardrails WIP",
        description:
          "Construir withMiddlewares, validación Zod LLM-friendly y guardrails de WIP, colisión de archivos y DoD.",
        type: "feature",
        status: "in_progress",
        priority: "critical",
        position: 1000,
        assignedAgentId: "agent-backend-1",
        requiresHumanReview: true,
        acceptanceCriteria: [
          { id: "ac-1", label: "Pipeline componible con manejo centralizado de AppError", done: true },
          { id: "ac-2", label: "Guardrails de WIP y colisión de targetFiles", done: true },
          { id: "ac-3", label: "Tests de integración para 409/422", done: false },
        ],
        targetFiles: [
          "src/server/middlewares/pipeline.ts",
          "src/server/middlewares/guardrails.ts",
        ],
        filesTouched: ["src/server/middlewares/pipeline.ts"],
        handoffNotes:
          "Pipeline y guardrails listos; faltan pruebas automatizadas de concurrencia.",
      },
      {
        projectId: project.id,
        code: "KAN-3",
        title: "Configurar servidor MCP con transporte stdio",
        description:
          "Exponer herramientas MCP (claim_next_task, report_task_progress, request_human_help, finish_task) conectadas al API REST local.",
        type: "feature",
        status: "ready",
        priority: "high",
        position: 1000,
        assignedAgentId: null,
        requiresHumanReview: false,
        acceptanceCriteria: [
          { id: "ac-1", label: "Registrar las 7 herramientas MCP con esquemas Zod", done: false },
          { id: "ac-2", label: "Enviar cabeceras x-actor-type y x-agent-id en cada llamada HTTP", done: false },
        ],
        targetFiles: ["mcp/server.ts", "mcp/client.ts"],
        filesTouched: [],
      },
      {
        projectId: project.id,
        code: "KAN-4",
        title: "Definir estrategia de notificaciones para bloqueos prolongados",
        description:
          "Evaluar si las tareas bloqueadas más de 30 minutos deben emitir alerta visual destacada y sonido opcional en el navegador.",
        type: "research",
        status: "blocked",
        priority: "high",
        position: 1000,
        assignedAgentId: null,
        requiresHumanReview: false,
        acceptanceCriteria: [
          { id: "ac-1", label: "Confirmar preferencia de alertas con el desarrollador", done: false },
          { id: "ac-2", label: "Implementar indicador visual en AgentStatusBar", done: false },
        ],
        targetFiles: ["src/components/AgentStatusBar.tsx"],
        filesTouched: [],
        blockerQuestion:
          "¿Prefieres solo resaltado visual en la tarjeta bloqueada o también notificaciones nativas del navegador (Notification API)?",
      },
      {
        projectId: project.id,
        code: "KAN-5",
        title: "Crear endpoint SSE /api/events/stream con keep-alive",
        description:
          "Implementar stream de eventos en tiempo real conectado al bus en memoria con heartbeat cada 15 segundos y limpieza de listeners.",
        type: "feature",
        status: "review",
        priority: "high",
        position: 1000,
        assignedAgentId: "agent-frontend-1",
        requiresHumanReview: true,
        acceptanceCriteria: [
          { id: "ac-1", label: "Enviar evento inicial connected al suscribirse", done: true },
          { id: "ac-2", label: "Enviar ping keep-alive cada 15s y limpiar al abortar", done: true },
        ],
        targetFiles: [
          "src/server/events/sseBus.ts",
          "src/app/api/events/stream/route.ts",
        ],
        filesTouched: [
          "src/server/events/sseBus.ts",
          "src/app/api/events/stream/route.ts",
        ],
        completionSummary:
          "Stream SSE implementado con singleton globalThis, keep-alive de 15s y limpieza automática en request.signal abort.",
      },
      {
        projectId: project.id,
        code: "KAN-6",
        title: "Añadir exportación de métricas de rendimiento por agente",
        description:
          "Calcular tiempo promedio por tarea, tasa de bloqueos y archivos más frecuentemente modificados en una vista secundaria.",
        type: "chore",
        status: "backlog",
        priority: "low",
        position: 1000,
        assignedAgentId: null,
        requiresHumanReview: false,
        acceptanceCriteria: [
          { id: "ac-1", label: "Agregar agregación SQL sobre task_events", done: false },
        ],
        targetFiles: ["src/server/services/metricsService.ts"],
        filesTouched: [],
      },
    ])
    .returning();

  // Link agent-backend-1 currentTaskId to KAN-2
  await db
    .update(agents)
    .set({ currentTaskId: task2.id, status: "working" })
    .where(eq(agents.id, "agent-backend-1"));

  // Dependencies: KAN-2 depends on KAN-1 (done); KAN-3 depends on KAN-1 (done); KAN-6 depends on KAN-2 (not done yet)
  await db.insert(taskDependencies).values([
    { taskId: task2.id, dependsOnTaskId: task1.id },
    { taskId: task3.id, dependsOnTaskId: task1.id },
    { taskId: task6.id, dependsOnTaskId: task2.id },
  ]);

  await db.insert(taskEvents).values([
    {
      projectId: project.id,
      taskId: task1.id,
      actorType: "agent",
      actorId: "agent-backend-1",
      eventType: "TASK_COMPLETED",
      payload: { code: task1.code, title: task1.title },
    },
    {
      projectId: project.id,
      taskId: task2.id,
      actorType: "agent",
      actorId: "agent-backend-1",
      eventType: "TASK_CLAIMED",
      payload: { code: task2.code, title: task2.title },
    },
    {
      projectId: project.id,
      taskId: task4.id,
      actorType: "agent",
      actorId: "agent-frontend-1",
      eventType: "TASK_BLOCKED",
      payload: {
        code: task4.code,
        blockerQuestion: task4.blockerQuestion,
      },
    },
    {
      projectId: project.id,
      taskId: task5.id,
      actorType: "agent",
      actorId: "agent-frontend-1",
      eventType: "TASK_SUBMITTED_FOR_REVIEW",
      payload: {
        code: task5.code,
        completionSummary: task5.completionSummary,
      },
    },
  ]);

  console.log(
    `Seeded project '${project.name}' (${project.id}) with 2 agents and 6 tasks (${[
      task1.code,
      task2.code,
      task3.code,
      task4.code,
      task5.code,
      task6.code,
    ].join(", ")}).`
  );
}

seed()
  .catch((err) => {
    console.error("Failed to seed database:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
