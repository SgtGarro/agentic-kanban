"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useBoardSSE } from "@/hooks/useBoardSSE";
import type { ProjectDTO, TaskDTO, TaskStatus } from "@/types/kanban";
import { AgentStatusBar, type BoardFilters } from "./AgentStatusBar";
import { CreateTaskModal } from "./CreateTaskModal";
import { KanbanBoard } from "./KanbanBoard";
import {
  extractApiError,
  STATUS_LABELS,
  type ToastItem,
} from "./kanban-ui-utils";
import { LiveActivityFeed } from "./LiveActivityFeed";
import { TaskDetailDrawer } from "./TaskDetailDrawer";

interface PendingBlockMove {
  task: TaskDTO;
  newPosition: number;
}

export function KanbanControlCenter() {
  const {
    projects,
    activeProjectId,
    setActiveProjectId,
    snapshot,
    loading,
    error,
    connectionStatus,
    selectedTaskId,
    selectedTask,
    setSelectedTaskId,
    refreshBoard,
    refreshProjects,
    optimisticUpdateTasks,
  } = useBoardSSE();

  const [filters, setFilters] = useState<BoardFilters>({
    search: "",
    agentId: "",
    priority: "",
    attentionOnly: false,
  });

  const [activityOpen, setActivityOpen] = useState<boolean>(false);
  const [createModalOpen, setCreateModalOpen] = useState<boolean>(false);
  const [createInitialStatus, setCreateInitialStatus] =
    useState<TaskStatus>("ready");
  const [projectModalOpen, setProjectModalOpen] = useState<boolean>(false);
  const [highlightedColumn, setHighlightedColumn] = useState<TaskStatus | null>(
    null
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Modal when dragging a card to "blocked" without an existing blockerQuestion
  const [pendingBlockMove, setPendingBlockMove] =
    useState<PendingBlockMove | null>(null);
  const [dragBlockerQuestion, setDragBlockerQuestion] = useState("");
  const [savingBlockMove, setSavingBlockMove] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const handleFocusColumn = useCallback((status: TaskStatus) => {
    const el = document.getElementById(`kanban-col-${status}`);
    if (el) {
      el.scrollIntoView({
        behavior: "smooth",
        inline: "center",
        block: "nearest",
      });
    }
    if (highlightTimeoutRef.current) {
      clearTimeout(highlightTimeoutRef.current);
    }
    // Reset momentarily if clicking the same column to re-trigger pulse animation
    setHighlightedColumn(null);
    requestAnimationFrame(() => {
      setHighlightedColumn(status);
    });
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightedColumn(null);
    }, 1400);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  // Global keyboard shortcuts (N, /, A, Escape)
  useEffect(() => {
    const isEditableTarget = (el: Element | null): boolean => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return true;
      }
      if ((el as HTMLElement).isContentEditable) return true;
      if (el.closest('[contenteditable="true"]')) return true;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === "Escape") {
        if (pendingBlockMove) {
          if (!savingBlockMove) {
            e.preventDefault();
            setPendingBlockMove(null);
          }
          return;
        }
        if (createModalOpen) {
          e.preventDefault();
          setCreateModalOpen(false);
          return;
        }
        if (selectedTaskId) {
          e.preventDefault();
          setSelectedTaskId(null);
          return;
        }
        if (document.activeElement === searchInputRef.current) {
          searchInputRef.current?.blur();
        }
        return;
      }

      // Ignore chorded browser shortcuts and text inputs
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(document.activeElement)) return;

      // Do not trigger board hotkeys while a modal or drawer is open
      if (
        createModalOpen ||
        projectModalOpen ||
        Boolean(pendingBlockMove) ||
        Boolean(selectedTaskId)
      ) {
        return;
      }

      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setCreateInitialStatus("ready");
        setCreateModalOpen(true);
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        setActivityOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    createModalOpen,
    projectModalOpen,
    pendingBlockMove,
    savingBlockMove,
    selectedTaskId,
    setSelectedTaskId,
  ]);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const allTasks = snapshot?.tasks ?? [];
  const agents = snapshot?.agents ?? [];
  const recentEvents = snapshot?.recentEvents ?? [];

  const filteredTasks = useMemo(() => {
    const query = filters.search.trim().toLowerCase();
    return allTasks.filter((task) => {
      if (filters.attentionOnly) {
        if (task.status !== "blocked" && task.status !== "review") {
          return false;
        }
      }
      if (filters.priority && task.priority !== filters.priority) {
        return false;
      }
      if (filters.agentId) {
        if (filters.agentId === "__unassigned__") {
          if (task.assignedAgentId !== null) return false;
        } else if (task.assignedAgentId !== filters.agentId) {
          return false;
        }
      }
      if (query) {
        const haystack = [
          task.code,
          task.title,
          task.description,
          task.type,
          task.assignedAgentId ?? "",
          ...task.targetFiles,
          ...task.filesTouched,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [allTasks, filters]);

  const executeTaskMove = useCallback(
    async (params: {
      task: TaskDTO;
      destinationStatus: TaskStatus;
      newPosition: number;
      blockerQuestion?: string;
    }) => {
      const { task, destinationStatus, newPosition, blockerQuestion } = params;

      const shouldUnassignAgent =
        task.status === "in_progress" &&
        (destinationStatus === "ready" || destinationStatus === "backlog");
      const isApprovingReview =
        task.status === "review" && destinationStatus === "done";

      // Immediate optimistic update
      optimisticUpdateTasks((prev) =>
        prev.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: destinationStatus,
                position: newPosition,
                ...(shouldUnassignAgent ? { assignedAgentId: null } : {}),
                ...(blockerQuestion !== undefined ? { blockerQuestion } : {}),
                updatedAt: new Date().toISOString(),
              }
            : t
        )
      );

      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: destinationStatus,
            position: newPosition,
            force: true,
            ...(shouldUnassignAgent ? { assignedAgentId: null } : {}),
            ...(isApprovingReview ? { reviewAction: "approve" } : {}),
            ...(blockerQuestion !== undefined ? { blockerQuestion } : {}),
          }),
        });

        if (!res.ok) {
          const msg = await extractApiError(
            res,
            `No se pudo mover ${task.code}`
          );
          pushToast({
            type: "error",
            title: `Movimiento rechazado (${task.code})`,
            description: msg,
          });
          await refreshBoard({ silent: true });
          return;
        }

        const data = (await res.json()) as { task: TaskDTO };
        optimisticUpdateTasks((prev) =>
          prev.map((t) => (t.id === data.task.id ? data.task : t))
        );

        if (task.status !== destinationStatus) {
          pushToast({
            type: "info",
            title: `${task.code} → ${STATUS_LABELS[destinationStatus]}`,
          });
        }
      } catch {
        pushToast({
          type: "error",
          title: "Error de red",
          description: "No se pudo guardar el cambio de posición.",
        });
        await refreshBoard({ silent: true });
      }
    },
    [optimisticUpdateTasks, pushToast, refreshBoard]
  );

  const handleMoveTask = useCallback(
    (params: {
      task: TaskDTO;
      destinationStatus: TaskStatus;
      newPosition: number;
    }) => {
      if (
        params.destinationStatus === "blocked" &&
        !params.task.blockerQuestion?.trim()
      ) {
        setPendingBlockMove({
          task: params.task,
          newPosition: params.newPosition,
        });
        setDragBlockerQuestion("");
        return;
      }

      void executeTaskMove(params);
    },
    [executeTaskMove]
  );

  const handleConfirmDragBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingBlockMove || !dragBlockerQuestion.trim()) return;
    setSavingBlockMove(true);
    try {
      await executeTaskMove({
        task: pendingBlockMove.task,
        destinationStatus: "blocked",
        newPosition: pendingBlockMove.newPosition,
        blockerQuestion: dragBlockerQuestion.trim(),
      });
      setPendingBlockMove(null);
      setDragBlockerQuestion("");
    } finally {
      setSavingBlockMove(false);
    }
  };

  const handleProjectCreated = useCallback(
    async (project: ProjectDTO) => {
      await refreshProjects();
      setActiveProjectId(project.id);
    },
    [refreshProjects, setActiveProjectId]
  );

  const handleOptimisticSingleTask = useCallback(
    (updated: TaskDTO) => {
      optimisticUpdateTasks((prev) =>
        prev.map((t) => (t.id === updated.id ? updated : t))
      );
    },
    [optimisticUpdateTasks]
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <AgentStatusBar
        projects={projects}
        activeProject={snapshot?.project ?? null}
        onSelectProject={setActiveProjectId}
        onProjectCreated={handleProjectCreated}
        tasks={allTasks}
        agents={agents}
        connectionStatus={connectionStatus}
        filters={filters}
        onFiltersChange={setFilters}
        searchInputRef={searchInputRef}
        highlightedColumn={highlightedColumn}
        onFocusColumn={handleFocusColumn}
        onOpenCreateTask={() => {
          setCreateInitialStatus("ready");
          setCreateModalOpen(true);
        }}
        activityOpen={activityOpen}
        onToggleActivity={() => setActivityOpen((prev) => !prev)}
        recentEventsCount={recentEvents.length}
        onSelectTask={setSelectedTaskId}
        onRefreshBoard={() => refreshBoard({ silent: true })}
        onModalOpenChange={setProjectModalOpen}
        onNotify={pushToast}
      />

      {/* Main Content: Kanban Board + Optional Live Activity Feed */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {loading && !snapshot ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-zinc-400">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
            <p className="text-xs font-medium">
              Cargando Centro de Control Kanban...
            </p>
          </div>
        ) : error && !snapshot ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertTriangle className="h-8 w-8 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                No se pudo cargar el tablero
              </h2>
              <p className="mt-1 max-w-md text-xs text-zinc-400">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => void refreshBoard({ silent: false })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reintentar
            </button>
          </div>
        ) : (
          <>
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <KanbanBoard
                allTasks={allTasks}
                filteredTasks={filteredTasks}
                agents={agents}
                selectedTaskId={selectedTaskId}
                highlightedColumn={highlightedColumn}
                onSelectTask={setSelectedTaskId}
                onOpenCreateInColumn={(colStatus) => {
                  setCreateInitialStatus(colStatus);
                  setCreateModalOpen(true);
                }}
                onMoveTask={handleMoveTask}
              />
            </main>

            {activityOpen && (
              <LiveActivityFeed
                events={recentEvents}
                connectionStatus={connectionStatus}
                onSelectTask={setSelectedTaskId}
                onClose={() => setActivityOpen(false)}
              />
            )}
          </>
        )}
      </div>

      {/* Task Detail & Human Intervention Drawer */}
      <TaskDetailDrawer
        task={selectedTask}
        allTasks={allTasks}
        agents={agents}
        onClose={() => setSelectedTaskId(null)}
        onSelectTask={setSelectedTaskId}
        onOptimisticUpdateTask={handleOptimisticSingleTask}
        onRefreshBoard={() => refreshBoard({ silent: true })}
        onNotify={pushToast}
      />

      {/* Create Task Modal */}
      <CreateTaskModal
        open={createModalOpen}
        projectId={activeProjectId ?? snapshot?.project?.id ?? null}
        initialStatus={createInitialStatus}
        existingTasks={allTasks}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(created) => {
          optimisticUpdateTasks((prev) =>
            prev.some((t) => t.id === created.id) ? prev : [...prev, created]
          );
          void refreshBoard({ silent: true });
        }}
        onNotify={pushToast}
      />

      {/* Blocker Question Modal when dragging a task directly into Blocked */}
      {pendingBlockMove && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => !savingBlockMove && setPendingBlockMove(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-amber-500/40 bg-zinc-950 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              <h3 className="text-sm font-semibold">
                Bloquear {pendingBlockMove.task.code}
              </h3>
            </div>
            <p className="mt-1.5 text-xs text-zinc-400">
              El guardrail de estado requiere una pregunta o motivo concreto para
              mover una tarea a <strong className="text-amber-200">Bloqueadas</strong>.
            </p>

            <form onSubmit={handleConfirmDragBlock} className="mt-3.5 space-y-3">
              <textarea
                required
                autoFocus
                rows={3}
                value={dragBlockerQuestion}
                onChange={(e) => setDragBlockerQuestion(e.target.value)}
                placeholder="Ej: ¿Usamos JWT en cookie HttpOnly o bearer token en header?"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-amber-400"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={savingBlockMove}
                  onClick={() => setPendingBlockMove(null)}
                  className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingBlockMove || !dragBlockerQuestion.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
                >
                  {savingBlockMove && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Confirmar Bloqueo
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={cn(
                "pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-xl backdrop-blur-md",
                toast.type === "error"
                  ? "border-rose-500/45 bg-zinc-950/95 text-rose-100"
                  : toast.type === "success"
                  ? "border-emerald-500/40 bg-zinc-950/95 text-emerald-100"
                  : "border-zinc-700 bg-zinc-950/95 text-zinc-100"
              )}
            >
              {toast.type === "error" ? (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              ) : toast.type === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold leading-snug">
                  {toast.title}
                </p>
                {toast.description && (
                  <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                    {toast.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
