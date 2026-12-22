import { KanbanApiClient, KanbanApiError } from "./apiClient";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ARCHITECT = {
  agentId: "neon-architect",
  agentName: "Neon Architect",
  agentRole: "architect",
};

const CODER = {
  agentId: "neon-coder",
  agentName: "Neon Coder",
  agentRole: "developer",
};

function log(actor: string, message: string) {
  const time = new Date().toLocaleTimeString("es-ES", { hour12: false });
  console.log(`[${time}] [${actor}] ${message}`);
}

async function runDemo() {
  const client = new KanbanApiClient();
  const runTag = Date.now().toString(36).slice(-4);

  console.log("==============================================================");
  console.log("  Agent Kanban — Simulación Multi-Agente en Vivo (SSE Demo)");
  console.log(`  API URL: ${client.baseUrl}`);
  console.log("==============================================================\n");

  // 1. Verificar que el servidor Next.js esté arriba
  let projectId: string;
  try {
    const board = await client.getBoard();
    projectId = board.project.id;
    log(
      "system",
      `Conectado al proyecto "${board.project.name}" (${board.project.slug}) con ${board.tasks.length} tareas actuales.`
    );
  } catch (err) {
    if (err instanceof KanbanApiError && err.code === "NETWORK_UNREACHABLE") {
      console.error(
        `\n[ERROR] No se pudo conectar con ${client.baseUrl}.\nEjecuta primero: pnpm dev\n`
      );
      process.exit(1);
    }
    throw err;
  }

  // 2. Registrar presencia de ambos agentes en paralelo
  log("system", "Registrando presencia de neon-architect y neon-coder...");
  await Promise.all([
    client.registerAgent({
      id: ARCHITECT.agentId,
      name: ARCHITECT.agentName,
      role: ARCHITECT.agentRole,
    }),
    client.registerAgent({
      id: CODER.agentId,
      name: CODER.agentName,
      role: CODER.agentRole,
    }),
  ]);
  log(ARCHITECT.agentId, "En línea (rol: architect)");
  log(CODER.agentId, "En línea (rol: developer)");
  await sleep(1100);

  // 3. neon-architect crea un mini lote de 2 tareas conectadas en ready
  log(
    ARCHITECT.agentId,
    "Creando lote de 2 tareas nuevas en 'ready' para ejecución en paralelo..."
  );
  const plan = await client.createWorkPlan(
    {
      projectId,
      tasks: [
        {
          tempId: `demo-arch-${runTag}`,
          title: `[Demo ${runTag}] Diseñar contrato de telemetría SSE`,
          description:
            "Definir esquema tipado para métricas en tiempo real y validarlo contra el bus SSE.",
          type: "feature",
          status: "ready",
          priority: "critical",
          requiresHumanReview: true,
          targetFiles: [`src/server/telemetry-${runTag}.ts`],
          acceptanceCriteria: [
            "Definir interfaz TelemetryMetricDTO tipada",
            "Emitir latencia de claim por SSE",
            "Documentar formato de evento para clientes MCP",
          ],
        },
        {
          tempId: `demo-code-${runTag}`,
          title: `[Demo ${runTag}] Implementar webhook de alertas de bloqueo`,
          description:
            "Notificar a Slack/Discord cuando un agente mueva una tarea a 'blocked'.",
          type: "feature",
          status: "ready",
          priority: "critical",
          requiresHumanReview: false,
          targetFiles: [`src/server/webhooks-${runTag}.ts`],
          acceptanceCriteria: [
            "Crear dispatcher HTTP con reintento exponencial",
            "Formatear mensaje con pregunta de bloqueo y enlace al tablero",
            "Confirmar canal destino con el equipo humano",
          ],
        },
      ],
    },
    ARCHITECT
  );

  log(
    ARCHITECT.agentId,
    `Plan creado: ${plan.tasks.map((t) => `${t.code} (${t.title})`).join(" | ")}`
  );
  await sleep(1300);

  // 4. Ambos agentes reclaman tareas en paralelo (atomically via SKIP LOCKED)
  log("system", "Lanzando claim_next_task en paralelo para ambos agentes...");
  const [claimArch, claimCoder] = await Promise.all([
    client.claimNextTask(
      {
        agentId: ARCHITECT.agentId,
        agentName: ARCHITECT.agentName,
        agentRole: ARCHITECT.agentRole,
        projectId,
      },
      ARCHITECT
    ),
    client.claimNextTask(
      {
        agentId: CODER.agentId,
        agentName: CODER.agentName,
        agentRole: CODER.agentRole,
        projectId,
      },
      CODER
    ),
  ]);

  if (claimArch.claimed && claimArch.task) {
    log(
      ARCHITECT.agentId,
      `Reclamó ${claimArch.task.code}: "${claimArch.task.title}"`
    );
  } else {
    log(
      ARCHITECT.agentId,
      `No pudo reclamar tarea (${claimArch.reason ?? "desconocido"}).`
    );
  }

  if (claimCoder.claimed && claimCoder.task) {
    log(
      CODER.agentId,
      `Reclamó ${claimCoder.task.code}: "${claimCoder.task.title}"`
    );
  } else {
    log(
      CODER.agentId,
      `No pudo reclamar tarea (${claimCoder.reason ?? "desconocido"}).`
    );
  }

  await sleep(1200);

  // 5. Ejecutar ambos flujos en paralelo para que se vean actualizaciones SSE simultáneas
  const runArchitectFlow = async () => {
    const task = claimArch.task;
    if (!task) return;

    const total = task.acceptanceCriteria.length;
    for (let i = 0; i < total; i++) {
      const criterion = task.acceptanceCriteria[i];
      await client.reportTaskProgress(
        task.id,
        {
          criterionId: criterion.id,
          done: true,
          filesTouched:
            i === 0
              ? [task.targetFiles[0] ?? `src/server/telemetry-${runTag}.ts`]
              : i === total - 1
                ? [`src/types/telemetry-${runTag}.ts`]
                : undefined,
          logNote: `Completado criterio ${i + 1}/${total}: ${criterion.label}`,
        },
        ARCHITECT
      );
      log(
        ARCHITECT.agentId,
        `${task.code} progreso ${i + 1}/${total} — ${criterion.label}`
      );
      await sleep(1300);
    }

    const summary = `Implementación completada (${total}/${total} criterios verificados). Lista para revisión humana.`;
    try {
      await client.updateTask(
        task.id,
        { status: "done", completionSummary: summary },
        ARCHITECT
      );
      log(ARCHITECT.agentId, `${task.code} completada -> movida a 'done'.`);
    } catch (err) {
      if (err instanceof KanbanApiError && err.code === "HUMAN_REVIEW_REQUIRED") {
        await client.updateTask(
          task.id,
          { status: "review", completionSummary: summary },
          ARCHITECT
        );
        log(
          ARCHITECT.agentId,
          `${task.code} requiere revisión humana -> enviada a 'review' para aprobación.`
        );
      } else {
        throw err;
      }
    }
  };

  const runCoderFlow = async () => {
    const task = claimCoder.task;
    if (!task) return;

    const total = task.acceptanceCriteria.length;
    const stepsBeforeBlock = Math.max(1, total - 1);

    for (let i = 0; i < stepsBeforeBlock; i++) {
      const criterion = task.acceptanceCriteria[i];
      await sleep(450);
      await client.reportTaskProgress(
        task.id,
        {
          criterionId: criterion.id,
          done: true,
          filesTouched:
            i === 0
              ? [task.targetFiles[0] ?? `src/server/webhooks-${runTag}.ts`]
              : undefined,
          logNote: `Avance ${i + 1}/${total}: ${criterion.label}`,
        },
        CODER
      );
      log(
        CODER.agentId,
        `${task.code} progreso ${i + 1}/${total} — ${criterion.label}`
      );
      await sleep(1100);
    }

    await client.updateTask(
      task.id,
      {
        status: "blocked",
        blockerQuestion:
          "¿Debemos enviar las alertas de bloqueo al canal #eng-alerts de Slack o a un webhook de Discord?",
        handoffNotes: `[${CODER.agentId}] Dispatcher y formato implementados (${stepsBeforeBlock}/${total}). Falta confirmar el canal destino para activar la integración.`,
      },
      CODER
    );
    log(
      CODER.agentId,
      `${task.code} movida a 'blocked' esperando respuesta humana.`
    );
  };

  await Promise.all([runArchitectFlow(), runCoderFlow()]);

  console.log("\n==============================================================");
  console.log("  Simulación finalizada.");
  console.log("  Revisa el tablero en http://localhost:3000 para:");
  console.log("   - Aprobar la tarea en 'Review' enviada por neon-architect");
  console.log("   - Responder la duda en 'Blocked' planteada por neon-coder");
  console.log("==============================================================\n");
}

runDemo().catch((err) => {
  if (err instanceof KanbanApiError) {
    console.error("\n" + err.formatForLlm() + "\n");
  } else {
    console.error("\n[Demo Error]", err);
  }
  process.exit(1);
});
