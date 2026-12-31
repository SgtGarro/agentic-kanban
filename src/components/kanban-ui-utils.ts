import type {
  ApiErrorResponse,
  TaskEventDTO,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/types/kanban";

export interface ColumnMeta {
  id: TaskStatus;
  title: string;
  shortTitle: string;
  description: string;
  emptyTitle: string;
  dotClass: string;
  badgeClass: string;
  topBorderClass: string;
  stepperActiveClass: string;
}

export const KANBAN_COLUMNS: ColumnMeta[] = [
  {
    id: "backlog",
    title: "Backlog",
    shortTitle: "Backlog",
    description: "Ideas y tareas por refinar",
    emptyTitle: "Backlog despejado",
    dotClass: "bg-zinc-500",
    badgeClass: "bg-zinc-800/80 text-zinc-300 border-zinc-700/80",
    topBorderClass: "border-t-zinc-700",
    stepperActiveClass: "border-zinc-600/80 bg-zinc-800/80 text-zinc-200",
  },
  {
    id: "ready",
    title: "Listas (Ready)",
    shortTitle: "Ready",
    description: "Con criterios listos para agentes",
    emptyTitle: "Cola lista vacía",
    dotClass: "bg-sky-400",
    badgeClass: "bg-sky-500/10 text-sky-300 border-sky-500/30",
    topBorderClass: "border-t-sky-500/60",
    stepperActiveClass: "border-sky-500/40 bg-sky-500/10 text-sky-200",
  },
  {
    id: "in_progress",
    title: "En Progreso",
    shortTitle: "En Progreso",
    description: "En ejecución activa",
    emptyTitle: "Sin ejecución activa",
    dotClass: "bg-cyan-400",
    badgeClass: "bg-cyan-500/10 text-cyan-300 border-cyan-500/30",
    topBorderClass: "border-t-cyan-400/80",
    stepperActiveClass: "border-cyan-500/45 bg-cyan-500/12 text-cyan-200",
  },
  {
    id: "blocked",
    title: "Bloqueadas",
    shortTitle: "Bloqueadas",
    description: "Esperando respuesta humana",
    emptyTitle: "Sin bloqueos activos",
    dotClass: "bg-amber-400",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/40",
    topBorderClass: "border-t-amber-500/80",
    stepperActiveClass: "border-amber-500/45 bg-amber-500/15 text-amber-200",
  },
  {
    id: "review",
    title: "En Revisión",
    shortTitle: "Revisión",
    description: "Entregas listas para aprobar",
    emptyTitle: "Sin entregas pendientes",
    dotClass: "bg-violet-400",
    badgeClass: "bg-violet-500/15 text-violet-300 border-violet-500/40",
    topBorderClass: "border-t-violet-500/80",
    stepperActiveClass: "border-violet-500/45 bg-violet-500/15 text-violet-200",
  },
  {
    id: "done",
    title: "Completadas",
    shortTitle: "Done",
    description: "Verificadas y terminadas",
    emptyTitle: "Aún sin completadas",
    dotClass: "bg-emerald-400",
    badgeClass: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
    topBorderClass: "border-t-emerald-500/80",
    stepperActiveClass: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
  },
];

export function getFileBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog",
  ready: "Listas (Ready)",
  in_progress: "En Progreso",
  blocked: "Bloqueadas",
  review: "En Revisión",
  done: "Completadas",
};

export const PRIORITY_META: Record<
  TaskPriority,
  { label: string; badgeClass: string; dotClass: string }
> = {
  critical: {
    label: "Crítica",
    badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/40",
    dotClass: "bg-rose-500",
  },
  high: {
    label: "Alta",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/40",
    dotClass: "bg-amber-400",
  },
  medium: {
    label: "Media",
    badgeClass: "bg-sky-500/10 text-sky-300 border-sky-500/30",
    dotClass: "bg-sky-400",
  },
  low: {
    label: "Baja",
    badgeClass: "bg-zinc-800/80 text-zinc-400 border-zinc-700/80",
    dotClass: "bg-zinc-500",
  },
};

export const TASK_TYPE_META: Record<
  TaskType,
  { label: string; badgeClass: string }
> = {
  feature: {
    label: "feature",
    badgeClass: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  },
  bug: {
    label: "bug",
    badgeClass: "bg-rose-500/10 text-rose-300 border-rose-500/30",
  },
  refactor: {
    label: "refactor",
    badgeClass: "bg-indigo-500/10 text-indigo-300 border-indigo-500/30",
  },
  chore: {
    label: "chore",
    badgeClass: "bg-zinc-800 text-zinc-300 border-zinc-700",
  },
  research: {
    label: "research",
    badgeClass: "bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30",
  },
  test: {
    label: "test",
    badgeClass: "bg-cyan-500/10 text-cyan-300 border-cyan-500/30",
  },
};

export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return "ahora";
  if (diffSec < 60) return `hace ${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `hace ${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `hace ${diffHr}h`;
  const diffDays = Math.floor(diffHr / 24);
  return `hace ${diffDays}d`;
}

export function formatClockTime(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function isHeartbeatStale(
  isoDate: string,
  thresholdMs = 120_000,
  nowMs = Date.now()
): boolean {
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return false;
  return nowMs - ts > thresholdMs;
}

export async function extractApiError(
  res: Response,
  fallback = "Ocurrió un error al comunicarse con el servidor."
): Promise<string> {
  try {
    const data = (await res.json()) as Partial<ApiErrorResponse>;
    if (data.issues && data.issues.length > 0) {
      return `${data.error ?? fallback} (${data.issues
        .map((i) => i.message)
        .join("; ")})`;
    }
    if (data.error && data.llmHint) {
      return `${data.error} — ${data.llmHint}`;
    }
    if (data.error) return data.error;
  } catch {
    // ignore parse errors
  }
  return `${fallback} (HTTP ${res.status})`;
}

export interface EventMeta {
  label: string;
  badgeClass: string;
}

export function getEventMeta(eventType: string): EventMeta {
  switch (eventType) {
    case "TASK_CREATED":
      return {
        label: "Tarea creada",
        badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30",
      };
    case "TASKS_BATCH_CREATED":
      return {
        label: "Lote creado",
        badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30",
      };
    case "TASK_CLAIMED":
      return {
        label: "Reclamada",
        badgeClass: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
      };
    case "TASK_PROGRESS":
      return {
        label: "Progreso",
        badgeClass: "bg-teal-500/15 text-teal-300 border-teal-500/30",
      };
    case "TASK_BLOCKED":
      return {
        label: "Bloqueada",
        badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/40",
      };
    case "TASK_BLOCK_RESOLVED":
      return {
        label: "Desbloqueada",
        badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
      };
    case "TASK_SUBMITTED_FOR_REVIEW":
      return {
        label: "A revisión",
        badgeClass: "bg-violet-500/15 text-violet-300 border-violet-500/40",
      };
    case "TASK_REVIEW_APPROVED":
      return {
        label: "Aprobada",
        badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
      };
    case "TASK_REVIEW_REJECTED":
      return {
        label: "Cambios pedidos",
        badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    case "TASK_COMPLETED":
      return {
        label: "Completada",
        badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
      };
    case "TASK_DELETED":
      return {
        label: "Eliminada",
        badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    case "AGENT_TASK_RELEASED":
      return {
        label: "Agente liberado",
        badgeClass: "bg-orange-500/15 text-orange-300 border-orange-500/40",
      };
    case "PROJECT_CREATED":
      return {
        label: "Proyecto creado",
        badgeClass: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
      };
    default:
      return {
        label: eventType.replaceAll("_", " ").toLowerCase(),
        badgeClass: "bg-zinc-800 text-zinc-300 border-zinc-700",
      };
  }
}

export function summarizeEventPayload(event: TaskEventDTO): string {
  const p = event.payload ?? {};
  switch (event.eventType) {
    case "TASK_CREATED":
      return typeof p.title === "string"
        ? `Creó "${p.title}" en ${STATUS_LABELS[(p.status as TaskStatus) ?? "backlog"] ?? p.status}`
        : "Nueva tarea creada";
    case "TASKS_BATCH_CREATED": {
      const count = typeof p.count === "number" ? p.count : 0;
      const codes = Array.isArray(p.codes) ? p.codes.join(", ") : "";
      return `Creó ${count} tareas${codes ? ` (${codes})` : ""}`;
    }
    case "TASK_CLAIMED":
      return "Tomó la tarea para ejecución activa";
    case "TASK_PROGRESS": {
      const parts: string[] = [];
      if (
        typeof p.completedCriteria === "number" &&
        typeof p.totalCriteria === "number"
      ) {
        parts.push(`checks ${p.completedCriteria}/${p.totalCriteria}`);
      }
      if (Array.isArray(p.filesTouchedAdded) && p.filesTouchedAdded.length > 0) {
        parts.push(`+${p.filesTouchedAdded.length} archivo(s)`);
      }
      if (typeof p.note === "string" && p.note.trim()) {
        parts.push(`"${p.note.slice(0, 72)}${p.note.length > 72 ? "…" : ""}"`);
      }
      return parts.length > 0 ? parts.join(" · ") : "Actualizó progreso";
    }
    case "TASK_BLOCKED":
      return typeof p.blockerQuestion === "string"
        ? `Pregunta: "${p.blockerQuestion}"`
        : "Bloqueó la tarea esperando respuesta";
    case "TASK_BLOCK_RESOLVED":
      return typeof p.humanAnswer === "string"
        ? `Respuesta: "${p.humanAnswer}"`
        : "Desbloqueó la tarea hacia Ready";
    case "TASK_SUBMITTED_FOR_REVIEW":
      return "Entregó la tarea para revisión humana";
    case "TASK_REVIEW_APPROVED":
      return typeof p.reviewFeedback === "string" && p.reviewFeedback
        ? `Aprobó: "${p.reviewFeedback}"`
        : "Aprobó y movió la tarea a Completadas";
    case "TASK_REVIEW_REJECTED":
      return typeof p.reviewFeedback === "string" && p.reviewFeedback
        ? `Pidió cambios: "${p.reviewFeedback}"`
        : "Devolvió la tarea a Ready con cambios";
    case "TASK_COMPLETED":
      return "Marcó la tarea como completada";
    case "TASK_DELETED":
      return typeof p.title === "string"
        ? `Eliminó "${p.title}"`
        : "Eliminó la tarea";
    case "AGENT_TASK_RELEASED":
      return typeof p.reason === "string" && p.reason
        ? `Liberó tarea: ${p.reason}`
        : `Liberó tarea de vuelta a ${String(p.targetStatus ?? "ready")}`;
    case "TASK_UPDATED": {
      const from = p.fromStatus as TaskStatus | undefined;
      const to = p.toStatus as TaskStatus | undefined;
      if (from && to && from !== to) {
        return `Movió ${STATUS_LABELS[from] ?? from} → ${STATUS_LABELS[to] ?? to}`;
      }
      return "Actualizó detalles de la tarea";
    }
    case "PROJECT_CREATED":
      return typeof p.name === "string"
        ? `Creó el proyecto "${p.name}"`
        : "Nuevo proyecto creado";
    default:
      return "Evento registrado";
  }
}

export interface ToastItem {
  id: string;
  type: "success" | "error" | "info";
  title: string;
  description?: string;
}
