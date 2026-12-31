"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronRight,
  Eye,
  Filter,
  FolderGit2,
  Loader2,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Terminal,
  Unlock,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { SSEConnectionStatus } from "@/hooks/useBoardSSE";
import type {
  AgentDTO,
  ProjectDTO,
  TaskDTO,
  TaskPriority,
  TaskStatus,
} from "@/types/kanban";
import {
  extractApiError,
  formatRelativeTime,
  isHeartbeatStale,
  KANBAN_COLUMNS,
  PRIORITY_META,
} from "./kanban-ui-utils";

export interface BoardFilters {
  search: string;
  agentId: string; // "" | "__unassigned__" | agent.id
  priority: "" | TaskPriority;
  attentionOnly: boolean;
}

interface AgentStatusBarProps {
  projects: ProjectDTO[];
  activeProject: ProjectDTO | null;
  onSelectProject: (projectId: string) => void;
  onProjectCreated: (project: ProjectDTO) => void;
  tasks: TaskDTO[];
  agents: AgentDTO[];
  connectionStatus: SSEConnectionStatus;
  filters: BoardFilters;
  onFiltersChange: (next: BoardFilters) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  highlightedColumn: TaskStatus | null;
  onFocusColumn: (status: TaskStatus) => void;
  onOpenCreateTask: () => void;
  activityOpen: boolean;
  onToggleActivity: () => void;
  recentEventsCount: number;
  onSelectTask: (taskId: string) => void;
  onRefreshBoard: () => Promise<void>;
  onModalOpenChange?: (open: boolean) => void;
  onNotify: (toast: {
    type: "success" | "error" | "info";
    title: string;
    description?: string;
  }) => void;
}

export function AgentStatusBar({
  projects,
  activeProject,
  onSelectProject,
  onProjectCreated,
  tasks,
  agents,
  connectionStatus,
  filters,
  onFiltersChange,
  searchInputRef,
  highlightedColumn,
  onFocusColumn,
  onOpenCreateTask,
  activityOpen,
  onToggleActivity,
  recentEventsCount,
  onSelectTask,
  onRefreshBoard,
  onModalOpenChange,
  onNotify,
}: AgentStatusBarProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [releasingAgentId, setReleasingAgentId] = useState<string | null>(null);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectRepoPath, setProjectRepoPath] = useState("");
  const [projectWip, setProjectWip] = useState(1);
  const [creatingProject, setCreatingProject] = useState(false);

  // Tick every 5 seconds so relative heartbeat times stay live
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  // Notify parent when New Project modal toggles so global shortcuts pause
  useEffect(() => {
    onModalOpenChange?.(showNewProjectModal);
  }, [showNewProjectModal, onModalOpenChange]);

  // Close New Project modal on Escape
  useEffect(() => {
    if (!showNewProjectModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creatingProject) {
        e.preventDefault();
        setShowNewProjectModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showNewProjectModal, creatingProject]);

  const countsByStatus = useMemo(() => {
    const counts: Record<TaskStatus, number> = {
      backlog: 0,
      ready: 0,
      in_progress: 0,
      blocked: 0,
      review: 0,
      done: 0,
    };
    for (const t of tasks) {
      counts[t.status] += 1;
    }
    return counts;
  }, [tasks]);

  const totalTasks = tasks.length;
  const doneCount = countsByStatus.done;
  const activeCount = countsByStatus.in_progress;
  const blockedCount = countsByStatus.blocked;
  const reviewCount = countsByStatus.review;
  const attentionCount = blockedCount + reviewCount;
  const completionPct =
    totalTasks > 0 ? Math.round((doneCount / totalTasks) * 100) : 0;

  const taskById = new Map(tasks.map((t) => [t.id, t]));

  const hasActiveFilters =
    filters.search.trim().length > 0 ||
    filters.agentId !== "" ||
    filters.priority !== "" ||
    filters.attentionOnly;

  const handleReleaseAgent = async (agent: AgentDTO) => {
    setReleasingAgentId(agent.id);
    try {
      const res = await fetch(
        `/api/agents/${encodeURIComponent(agent.id)}/release`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetStatus: "ready",
            reason: "Liberado manualmente desde el Centro de Control.",
          }),
        }
      );

      if (!res.ok) {
        const msg = await extractApiError(
          res,
          `No se pudo liberar al agente ${agent.name}`
        );
        onNotify({ type: "error", title: "Error al liberar agente", description: msg });
        return;
      }

      const data = (await res.json()) as { releasedTasks?: TaskDTO[] };
      const count = data.releasedTasks?.length ?? 0;
      onNotify({
        type: "success",
        title: `Agente ${agent.name} liberado`,
        description:
          count > 0
            ? `${count} tarea(s) devuelta(s) a Listas (Ready).`
            : "Estado actualizado a Disponible.",
      });
      await onRefreshBoard();
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo contactar al servidor para liberar el agente.",
      });
    } finally {
      setReleasingAgentId(null);
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectName.trim()) return;
    setCreatingProject(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: projectName.trim(),
          repoPath: projectRepoPath.trim() || null,
          wipLimitPerAgent: projectWip,
        }),
      });
      if (!res.ok) {
        const msg = await extractApiError(res, "No se pudo crear el proyecto");
        onNotify({ type: "error", title: "Error al crear proyecto", description: msg });
        return;
      }
      const data = (await res.json()) as { project: ProjectDTO };
      onNotify({
        type: "success",
        title: `Proyecto "${data.project.name}" creado`,
        description: `Slug: ${data.project.slug}`,
      });
      setProjectName("");
      setProjectRepoPath("");
      setProjectWip(1);
      setShowNewProjectModal(false);
      onProjectCreated(data.project);
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo crear el proyecto.",
      });
    } finally {
      setCreatingProject(false);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/95 backdrop-blur-md">
      {/* Row 1: Brand, Project Selector, Live Metrics, Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
        <div className="flex flex-wrap items-center gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-semibold tracking-tight text-zinc-100">
                  Agent Kanban
                </h1>
                {/* Live SSE Status Pill */}
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                    connectionStatus === "connected"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                  )}
                  title="Estado de la conexión en tiempo real (Server-Sent Events)"
                >
                  <span className="relative flex h-2 w-2">
                    <span
                      className={cn(
                        "absolute inline-flex h-full w-full animate-ping rounded-full opacity-75",
                        connectionStatus === "connected"
                          ? "bg-emerald-400"
                          : "bg-amber-400"
                      )}
                    />
                    <span
                      className={cn(
                        "relative inline-flex h-2 w-2 rounded-full",
                        connectionStatus === "connected"
                          ? "bg-emerald-400"
                          : "bg-amber-400"
                      )}
                    />
                  </span>
                  {connectionStatus === "connected"
                    ? "En vivo · SSE conectado"
                    : connectionStatus === "connecting"
                    ? "Conectando SSE..."
                    : "Reconectando..."}
                </span>
              </div>
            </div>
          </div>

          <div className="hidden h-5 w-px bg-zinc-800 sm:block" />

          {/* Project Selector + New Project */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex items-center">
              <FolderGit2 className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
              <select
                aria-label="Seleccionar proyecto"
                value={activeProject?.id ?? ""}
                onChange={(e) => onSelectProject(e.target.value)}
                className="h-8 rounded-md border border-zinc-800 bg-zinc-900/90 pl-8 pr-7 text-xs font-medium text-zinc-100 outline-none transition hover:border-zinc-700 focus:border-cyan-500/60"
              >
                {projects.length === 0 && (
                  <option value="">Cargando proyectos...</option>
                )}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setShowNewProjectModal(true)}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/70 px-2 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
              title="Crear nuevo proyecto"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Proyecto</span>
            </button>
          </div>
        </div>

        {/* Center/Right: Board Metrics Summary + Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Metrics */}
          <div className="hidden items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/60 px-2.5 py-1 text-xs xl:flex">
            <div className="flex items-center gap-1.5 text-zinc-300">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              <span className="font-mono font-medium text-zinc-100">
                {completionPct}%
              </span>
              <span className="text-zinc-500">
                ({doneCount}/{totalTasks})
              </span>
              <div className="ml-0.5 h-1.5 w-14 overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${completionPct}%` }}
                />
              </div>
            </div>

            <span className="h-3.5 w-px bg-zinc-800" />

            <div className="flex items-center gap-1 text-cyan-300">
              <Radio className="h-3 w-3" />
              <span className="font-mono">{activeCount}</span>
              <span className="text-zinc-400">activas</span>
            </div>

            <span className="h-3.5 w-px bg-zinc-800" />

            <button
              type="button"
              onClick={() =>
                onFiltersChange({
                  ...filters,
                  attentionOnly: !filters.attentionOnly,
                })
              }
              className={cn(
                "flex items-center gap-1 rounded px-1.5 py-0.5 transition",
                blockedCount > 0
                  ? "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                  : "text-zinc-500 hover:text-zinc-300"
              )}
              title="Filtrar tareas que requieren tu atención"
            >
              <AlertTriangle className="h-3 w-3" />
              <span className="font-mono">{blockedCount}</span>
              <span>bloq.</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onFiltersChange({
                  ...filters,
                  attentionOnly: !filters.attentionOnly,
                })
              }
              className={cn(
                "flex items-center gap-1 rounded px-1.5 py-0.5 transition",
                reviewCount > 0
                  ? "bg-violet-500/15 text-violet-300 hover:bg-violet-500/25"
                  : "text-zinc-500 hover:text-zinc-300"
              )}
              title="Filtrar tareas en revisión humana"
            >
              <Eye className="h-3 w-3" />
              <span className="font-mono">{reviewCount}</span>
              <span>rev.</span>
            </button>
          </div>

          {/* Primary Actions */}
          <button
            type="button"
            onClick={onOpenCreateTask}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 shadow-sm transition hover:bg-white active:scale-[0.99]"
            title="Crear nueva tarea (atajo: N)"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
            <span>Nueva Tarea</span>
            <kbd className="ml-0.5 hidden rounded border border-zinc-950/20 bg-zinc-950/10 px-1 py-0.2 font-mono text-[10px] font-semibold text-zinc-700 sm:inline-block">
              N
            </kbd>
          </button>

          <button
            type="button"
            onClick={onToggleActivity}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition",
              activityOpen
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
            )}
            title="Mostrar u ocultar consola de actividad en vivo (atajo: A)"
          >
            <span className="relative flex items-center">
              <Terminal className="h-3.5 w-3.5" />
              {connectionStatus === "connected" && !activityOpen && (
                <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-cyan-400" />
              )}
            </span>
            <span className="hidden sm:inline">Actividad</span>
            <span className="rounded bg-zinc-800/90 px-1.5 py-0.2 font-mono text-[10px] text-zinc-300">
              {recentEventsCount}
            </span>
            <kbd
              className={cn(
                "hidden rounded border px-1 py-0.2 font-mono text-[10px] sm:inline-block",
                activityOpen
                  ? "border-cyan-400/35 bg-cyan-500/20 text-cyan-200"
                  : "border-zinc-700/80 bg-zinc-800/80 text-zinc-400"
              )}
            >
              A
            </kbd>
          </button>
        </div>
      </div>

      {/* Row 2: Live Multi-Agent Chips */}
      <div className="flex items-center gap-2 overflow-x-auto border-t border-zinc-800/70 bg-zinc-950/60 px-4 py-2 lg:px-5">
        <div className="flex shrink-0 items-center gap-1.5 pr-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
          <Bot className="h-3.5 w-3.5 text-zinc-400" />
          <span>Agentes ({agents.length})</span>
        </div>

        {agents.length === 0 ? (
          <span className="text-xs text-zinc-500">
            Ningún agente registrado todavía — conecta un cliente MCP o llama a{" "}
            <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
              POST /api/agents
            </code>
          </span>
        ) : (
          <div className="flex items-center gap-2">
            {agents.map((agent) => {
              const activeTask =
                (agent.currentTaskId ? taskById.get(agent.currentTaskId) : undefined) ??
                tasks.find(
                  (t) => t.assignedAgentId === agent.id && t.status === "in_progress"
                );
              const isWorking = agent.status === "working" || Boolean(activeTask);
              const isStale = isHeartbeatStale(agent.lastHeartbeatAt, 120_000, nowMs);
              const isSelectedFilter = filters.agentId === agent.id;

              return (
                <div
                  key={agent.id}
                  className={cn(
                    "group flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-1 text-xs transition",
                    isWorking
                      ? isStale
                        ? "border-amber-500/45 bg-amber-500/10"
                        : "border-cyan-500/35 bg-cyan-500/[0.07]"
                      : "border-zinc-800/90 bg-zinc-900/60 hover:border-zinc-700",
                    isSelectedFilter && "ring-1 ring-cyan-400"
                  )}
                >
                  {/* Status dot */}
                  <span className="relative flex h-2 w-2 shrink-0">
                    {isWorking && (
                      <span
                        className={cn(
                          "absolute inline-flex h-full w-full animate-ping rounded-full opacity-75",
                          isStale ? "bg-amber-400" : "bg-cyan-400"
                        )}
                      />
                    )}
                    <span
                      className={cn(
                        "relative inline-flex h-2 w-2 rounded-full",
                        isWorking
                          ? isStale
                            ? "bg-amber-400"
                            : "bg-cyan-400"
                          : agent.status === "offline"
                          ? "bg-zinc-600"
                          : "bg-emerald-400"
                      )}
                    />
                  </span>

                  {/* Agent identity (click to filter by this agent) */}
                  <button
                    type="button"
                    onClick={() =>
                      onFiltersChange({
                        ...filters,
                        agentId: isSelectedFilter ? "" : agent.id,
                      })
                    }
                    className="flex items-center gap-1.5 text-left"
                    title={`Filtrar tablero por ${agent.name} (${agent.id})`}
                  >
                    <span className="font-medium text-zinc-100">{agent.name}</span>
                    <span className="rounded border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.2 font-mono text-[10px] text-zinc-400">
                      {agent.role}
                    </span>
                  </button>

                  {/* Working vs Available status */}
                  {activeTask ? (
                    <button
                      type="button"
                      onClick={() => onSelectTask(activeTask.id)}
                      className="flex items-center gap-1 rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-cyan-300 transition hover:bg-cyan-500/25"
                      title={`Abrir ${activeTask.code}: ${activeTask.title}`}
                    >
                      <span>Trabajando en {activeTask.code}</span>
                    </button>
                  ) : isWorking ? (
                    <span className="text-[11px] text-cyan-300">Trabajando</span>
                  ) : (
                    <span className="text-[11px] text-emerald-400/90">
                      Disponible
                    </span>
                  )}

                  {/* Heartbeat relative time */}
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      isStale && isWorking ? "text-amber-300 font-semibold" : "text-zinc-500"
                    )}
                    title={`Último heartbeat: ${new Date(agent.lastHeartbeatAt).toLocaleString("es-ES")}`}
                  >
                    {formatRelativeTime(agent.lastHeartbeatAt, nowMs)}
                  </span>

                  {/* Direct Release Button when agent holds an active task */}
                  {isWorking && (
                    <button
                      type="button"
                      disabled={releasingAgentId === agent.id}
                      onClick={() => handleReleaseAgent(agent)}
                      className={cn(
                        "ml-0.5 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50",
                        isStale
                          ? "border-amber-500/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                          : "border-zinc-700 bg-zinc-800/90 text-zinc-200 hover:border-amber-500/50 hover:bg-amber-500/15 hover:text-amber-200"
                      )}
                      title="Liberar la tarea activa de este agente y devolverla a Listas (Ready)"
                    >
                      {releasingAgentId === agent.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Unlock className="h-3 w-3" />
                      )}
                      <span>Liberar</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Row 3: Quick Hot Filters + Interactive Pipeline Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 bg-zinc-950/80 px-4 py-2 lg:px-5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              ref={searchInputRef}
              type="text"
              value={filters.search}
              onChange={(e) =>
                onFiltersChange({ ...filters, search: e.target.value })
              }
              placeholder="Buscar KAN-1, título, archivo..."
              className="h-7 w-52 rounded-md border border-zinc-800 bg-zinc-900/90 pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none transition focus:border-cyan-500/60 sm:w-60"
            />
            {filters.search ? (
              <button
                type="button"
                onClick={() => onFiltersChange({ ...filters, search: "" })}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                title="Limpiar búsqueda"
              >
                <X className="h-3 w-3" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded border border-zinc-700/80 bg-zinc-800/80 px-1.5 py-0.2 font-mono text-[10px] text-zinc-400">
                /
              </kbd>
            )}
          </div>

          {/* Agent Filter */}
          <div className="relative flex items-center">
            <Filter className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500" />
            <select
              aria-label="Filtrar por agente"
              value={filters.agentId}
              onChange={(e) =>
                onFiltersChange({ ...filters, agentId: e.target.value })
              }
              className="h-7 rounded-md border border-zinc-800 bg-zinc-900/90 pl-7 pr-6 text-xs text-zinc-200 outline-none transition hover:border-zinc-700 focus:border-cyan-500/60"
            >
              <option value="">Todos los agentes</option>
              <option value="__unassigned__">Sin asignar</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.role})
                </option>
              ))}
            </select>
          </div>

          {/* Priority Filter */}
          <select
            aria-label="Filtrar por prioridad"
            value={filters.priority}
            onChange={(e) =>
              onFiltersChange({
                ...filters,
                priority: e.target.value as "" | TaskPriority,
              })
            }
            className="h-7 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 text-xs text-zinc-200 outline-none transition hover:border-zinc-700 focus:border-cyan-500/60"
          >
            <option value="">Toda prioridad</option>
            {(Object.keys(PRIORITY_META) as TaskPriority[]).map((prio) => (
              <option key={prio} value={prio}>
                Prioridad: {PRIORITY_META[prio].label}
              </option>
            ))}
          </select>

          {/* Needs Human Attention Toggle */}
          <button
            type="button"
            onClick={() =>
              onFiltersChange({
                ...filters,
                attentionOnly: !filters.attentionOnly,
              })
            }
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition",
              filters.attentionOnly
                ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                : attentionCount > 0
                ? "border-amber-500/30 bg-zinc-900/80 text-amber-300/90 hover:border-amber-500/50"
                : "border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            )}
          >
            <AlertTriangle className="h-3 w-3" />
            <span>Solo requieren mi atención</span>
            <span
              className={cn(
                "rounded px-1.5 py-0.2 font-mono text-[10px]",
                attentionCount > 0
                  ? "bg-amber-500/20 text-amber-200"
                  : "bg-zinc-800 text-zinc-400"
              )}
            >
              {attentionCount}
            </span>
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() =>
                onFiltersChange({
                  search: "",
                  agentId: "",
                  priority: "",
                  attentionOnly: false,
                })
              }
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RotateCcw className="h-3 w-3" />
              Limpiar
            </button>
          )}
        </div>

        {/* Interactive Pipeline Stepper: 6 Connected Stage Pills */}
        <nav
          aria-label="Flujo de etapas Kanban"
          className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-zinc-800/80 bg-zinc-900/55 p-0.5"
        >
          {KANBAN_COLUMNS.map((col, idx) => {
            const count = countsByStatus[col.id];
            const isHighlighted = highlightedColumn === col.id;
            const hasItems = count > 0;

            return (
              <div key={col.id} className="flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={() => onFocusColumn(col.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition",
                    isHighlighted
                      ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-100"
                      : hasItems
                      ? cn(
                          col.stepperActiveClass,
                          "hover:brightness-110"
                        )
                      : "border-transparent text-zinc-500 hover:border-zinc-800 hover:bg-zinc-800/60 hover:text-zinc-300"
                  )}
                  title={`Ir y resaltar columna "${col.title}" (${count})`}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      col.dotClass,
                      !hasItems && "opacity-50"
                    )}
                  />
                  <span className="whitespace-nowrap">{col.shortTitle}</span>
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      hasItems ? "opacity-90" : "text-zinc-600"
                    )}
                  >
                    {count}
                  </span>
                </button>
                {idx < KANBAN_COLUMNS.length - 1 && (
                  <ChevronRight className="mx-0.5 h-3 w-3 shrink-0 text-zinc-700" />
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* New Project Modal */}
      {showNewProjectModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => !creatingProject && setShowNewProjectModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800/80 pb-3">
              <div className="flex items-center gap-2">
                <FolderGit2 className="h-4 w-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  Nuevo Proyecto
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowNewProjectModal(false)}
                className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Nombre del proyecto *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="Ej: Plataforma de Pagos v2"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Ruta del repositorio (opcional)
                </label>
                <input
                  type="text"
                  value={projectRepoPath}
                  onChange={(e) => setProjectRepoPath(e.target.value)}
                  placeholder="Ej: C:\Developer\mi-repo"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Límite WIP por agente
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={projectWip}
                  onChange={(e) =>
                    setProjectWip(Math.max(1, Number(e.target.value) || 1))
                  }
                  className="w-24 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-cyan-500"
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  Máximo de tareas simultáneas en &quot;En Progreso&quot; por agente (recomendado: 1).
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewProjectModal(false)}
                  className="rounded-md border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingProject || !projectName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                >
                  {creatingProject && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Crear Proyecto
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </header>
  );
}
