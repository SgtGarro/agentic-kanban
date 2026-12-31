"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  FileCode2,
  History,
  Link2,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  User,
  X,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  AgentDTO,
  TaskDTO,
  TaskEventDTO,
  TaskPriority,
  TaskStatus,
} from "@/types/kanban";
import {
  extractApiError,
  formatClockTime,
  formatRelativeTime,
  getEventMeta,
  PRIORITY_META,
  STATUS_LABELS,
  summarizeEventPayload,
  TASK_TYPE_META,
} from "./kanban-ui-utils";

interface TaskDetailDrawerProps {
  task: TaskDTO | null;
  allTasks: TaskDTO[];
  agents: AgentDTO[];
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onOptimisticUpdateTask: (updated: TaskDTO) => void;
  onRefreshBoard: () => Promise<void>;
  onNotify: (toast: {
    type: "success" | "error" | "info";
    title: string;
    description?: string;
  }) => void;
}

export function TaskDetailDrawer({
  task,
  allTasks,
  agents,
  onClose,
  onSelectTask,
  onOptimisticUpdateTask,
  onRefreshBoard,
  onNotify,
}: TaskDetailDrawerProps) {
  const [events, setEvents] = useState<TaskEventDTO[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  // Blocked intervention form
  const [humanAnswer, setHumanAnswer] = useState("");
  const [resolveNote, setResolveNote] = useState("");
  const [resolvingBlock, setResolvingBlock] = useState(false);

  // Review intervention form
  const [reviewFeedback, setReviewFeedback] = useState("");
  const [submittingReview, setSubmittingReview] = useState<
    "approve" | "reject" | null
  >(null);

  // Quick status change to blocked prompt
  const [pendingBlockStatus, setPendingBlockStatus] = useState(false);
  const [inlineBlockerQuestion, setInlineBlockerQuestion] = useState("");

  // Criteria interactions
  const [togglingCriterionId, setTogglingCriterionId] = useState<string | null>(
    null
  );
  const [newCriterionLabel, setNewCriterionLabel] = useState("");
  const [addingCriterion, setAddingCriterion] = useState(false);

  // Inline details editing (title, description, targetFiles)
  const [editingDetails, setEditingDetails] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [targetFilesDraft, setTargetFilesDraft] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);

  // Handoff notes append / edit
  const [editingHandoff, setEditingHandoff] = useState(false);
  const [handoffDraft, setHandoffDraft] = useState("");
  const [appendLogNote, setAppendLogNote] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);

  // Delete confirmation
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [updatingField, setUpdatingField] = useState(false);

  const taskId = task?.id ?? null;
  const taskUpdatedAt = task?.updatedAt ?? null;

  const loadTaskDetails = useCallback(async (id: string) => {
    setLoadingEvents(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        task: TaskDTO;
        events: TaskEventDTO[];
      };
      setEvents(data.events ?? []);
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingEvents(false);
    }
  }, []);

  // Reload task history when task changes or updates via SSE
  useEffect(() => {
    if (!taskId) {
      setEvents([]);
      return;
    }
    void loadTaskDetails(taskId);
  }, [taskId, taskUpdatedAt, loadTaskDetails]);

  // Reset form states when switching to a different task
  useEffect(() => {
    setHumanAnswer("");
    setResolveNote("");
    setReviewFeedback("");
    setPendingBlockStatus(false);
    setInlineBlockerQuestion("");
    setNewCriterionLabel("");
    setEditingDetails(false);
    setTitleDraft("");
    setDescriptionDraft("");
    setTargetFilesDraft("");
    setEditingHandoff(false);
    setAppendLogNote("");
    setConfirmDelete(false);
  }, [taskId]);

  // Cancel inline edit on Escape before allowing global Escape to close drawer
  useEffect(() => {
    if (!task) return;
    if (!editingDetails && !editingHandoff) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (editingDetails && !savingDetails) setEditingDetails(false);
        if (editingHandoff && !savingNotes) setEditingHandoff(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [task, editingDetails, editingHandoff, savingDetails, savingNotes]);

  const taskMap = useMemo(
    () => new Map(allTasks.map((t) => [t.id, t])),
    [allTasks]
  );

  const assignedAgent = useMemo(
    () =>
      task?.assignedAgentId
        ? agents.find((a) => a.id === task.assignedAgentId)
        : undefined,
    [agents, task]
  );

  const parsedDraftTargetFiles = useMemo(() => {
    return Array.from(
      new Set(
        targetFilesDraft
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }, [targetFilesDraft]);

  if (!task) return null;

  const startEditingDetails = () => {
    setTitleDraft(task.title);
    setDescriptionDraft(task.description ?? "");
    setTargetFilesDraft(task.targetFiles.join("\n"));
    setEditingDetails(true);
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = titleDraft.trim();
    if (!trimmedTitle) return;

    const trimmedDescription = descriptionDraft.trim();
    const nextTargetFiles = parsedDraftTargetFiles;
    const prevTask = task;

    // Optimistic update
    onOptimisticUpdateTask({
      ...task,
      title: trimmedTitle,
      description: trimmedDescription,
      targetFiles: nextTargetFiles,
      updatedAt: new Date().toISOString(),
    });

    setSavingDetails(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmedTitle,
          description: trimmedDescription,
          targetFiles: nextTargetFiles,
        }),
      });

      if (!res.ok) {
        onOptimisticUpdateTask(prevTask);
        const msg = await extractApiError(
          res,
          "No se pudieron guardar los detalles"
        );
        onNotify({
          type: "error",
          title: "Error al actualizar detalles",
          description: msg,
        });
        return;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      setEditingDetails(false);
      onNotify({
        type: "success",
        title: `Detalles de ${task.code} actualizados`,
      });
      await loadTaskDetails(task.id);
    } catch {
      onOptimisticUpdateTask(prevTask);
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudieron guardar los cambios de la tarea.",
      });
    } finally {
      setSavingDetails(false);
    }
  };

  const typeMeta = TASK_TYPE_META[task.type];
  const totalCriteria = task.acceptanceCriteria.length;
  const doneCriteria = task.acceptanceCriteria.filter((c) => c.done).length;
  const criteriaPct =
    totalCriteria > 0 ? Math.round((doneCriteria / totalCriteria) * 100) : 0;

  const patchTask = async (
    payload: Record<string, unknown>,
    successTitle?: string
  ) => {
    setUpdatingField(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, force: true }),
      });

      if (!res.ok) {
        const msg = await extractApiError(res, "No se pudo actualizar la tarea");
        onNotify({ type: "error", title: "Error al actualizar", description: msg });
        return null;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      if (successTitle) {
        onNotify({ type: "success", title: successTitle });
      }
      await loadTaskDetails(task.id);
      return data.task;
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo guardar el cambio.",
      });
      return null;
    } finally {
      setUpdatingField(false);
    }
  };

  const handleStatusChange = async (nextStatus: TaskStatus) => {
    if (nextStatus === task.status) return;
    if (nextStatus === "blocked" && !task.blockerQuestion?.trim()) {
      setPendingBlockStatus(true);
      setInlineBlockerQuestion("");
      return;
    }
    setPendingBlockStatus(false);
    await patchTask(
      { status: nextStatus },
      `${task.code} movida a ${STATUS_LABELS[nextStatus]}`
    );
  };

  const handleConfirmInlineBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineBlockerQuestion.trim()) return;
    const updated = await patchTask(
      {
        status: "blocked",
        blockerQuestion: inlineBlockerQuestion.trim(),
      },
      `${task.code} marcada como Bloqueada`
    );
    if (updated) {
      setPendingBlockStatus(false);
      setInlineBlockerQuestion("");
    }
  };

  const handleResolveBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!humanAnswer.trim()) return;
    setResolvingBlock(true);
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(task.id)}/resolve-block`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            humanAnswer: humanAnswer.trim(),
            targetStatus: "ready",
            ...(resolveNote.trim() ? { handoffNote: resolveNote.trim() } : {}),
          }),
        }
      );

      if (!res.ok) {
        const msg = await extractApiError(
          res,
          "No se pudo desbloquear la tarea"
        );
        onNotify({
          type: "error",
          title: "Error al desbloquear",
          description: msg,
        });
        return;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      setHumanAnswer("");
      setResolveNote("");
      onNotify({
        type: "success",
        title: `${task.code} desbloqueada → Ready`,
        description: "Tu respuesta fue registrada y la tarea está lista para retomarse.",
      });
      await loadTaskDetails(task.id);
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo enviar la respuesta.",
      });
    } finally {
      setResolvingBlock(false);
    }
  };

  const handleReviewAction = async (action: "approve" | "reject") => {
    setSubmittingReview(action);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reviewAction: action,
          ...(reviewFeedback.trim()
            ? { reviewFeedback: reviewFeedback.trim() }
            : {}),
        }),
      });

      if (!res.ok) {
        const msg = await extractApiError(res, "Error en acción de revisión");
        onNotify({ type: "error", title: "Error en revisión", description: msg });
        return;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      setReviewFeedback("");
      onNotify({
        type: "success",
        title:
          action === "approve"
            ? `${task.code} aprobada → Completadas`
            : `${task.code} devuelta a Ready`,
        description:
          action === "approve"
            ? "Entrega aprobada correctamente."
            : "Se registró tu feedback en handoffNotes para el próximo agente.",
      });
      await loadTaskDetails(task.id);
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo completar la acción de revisión.",
      });
    } finally {
      setSubmittingReview(null);
    }
  };

  const handleToggleCriterion = async (criterionId: string, nextDone: boolean) => {
    setTogglingCriterionId(criterionId);
    // Optimistic update
    const prevTask = task;
    onOptimisticUpdateTask({
      ...task,
      acceptanceCriteria: task.acceptanceCriteria.map((c) =>
        c.id === criterionId ? { ...c, done: nextDone } : c
      ),
    });

    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(task.id)}/progress`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ criterionId, done: nextDone }),
        }
      );

      if (!res.ok) {
        onOptimisticUpdateTask(prevTask);
        const msg = await extractApiError(res, "No se pudo actualizar el check");
        onNotify({ type: "error", title: "Error al marcar criterio", description: msg });
        return;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      await loadTaskDetails(task.id);
    } catch {
      onOptimisticUpdateTask(prevTask);
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo guardar el progreso del criterio.",
      });
    } finally {
      setTogglingCriterionId(null);
    }
  };

  const handleAddCriterion = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newCriterionLabel.trim();
    if (!label) return;
    setAddingCriterion(true);
    try {
      const nextCriteria = [
        ...task.acceptanceCriteria.map((c) => ({
          id: c.id,
          label: c.label,
          done: c.done,
        })),
        { label, done: false },
      ];
      const updated = await patchTask(
        { acceptanceCriteria: nextCriteria },
        "Criterio añadido"
      );
      if (updated) {
        setNewCriterionLabel("");
      }
    } finally {
      setAddingCriterion(false);
    }
  };

  const handleAppendLogNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = appendLogNote.trim();
    if (!note) return;
    setSavingNotes(true);
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(task.id)}/progress`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ logNote: note }),
        }
      );
      if (!res.ok) {
        const msg = await extractApiError(res, "No se pudo añadir la nota");
        onNotify({ type: "error", title: "Error al añadir nota", description: msg });
        return;
      }
      const data = (await res.json()) as { task: TaskDTO };
      onOptimisticUpdateTask(data.task);
      setAppendLogNote("");
      onNotify({ type: "success", title: "Nota añadida a bitácora" });
      await loadTaskDetails(task.id);
    } finally {
      setSavingNotes(false);
    }
  };

  const handleSaveFullHandoff = async () => {
    setSavingNotes(true);
    try {
      const updated = await patchTask(
        { handoffNotes: handoffDraft.trim() || null },
        "Bitácora actualizada"
      );
      if (updated) {
        setEditingHandoff(false);
      }
    } finally {
      setSavingNotes(false);
    }
  };

  const handleDeleteTask = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const msg = await extractApiError(res, "No se pudo eliminar la tarea");
        onNotify({ type: "error", title: "Error al eliminar", description: msg });
        return;
      }
      onNotify({
        type: "info",
        title: `Tarea ${task.code} eliminada`,
      });
      onClose();
      await onRefreshBoard();
    } catch {
      onNotify({
        type: "error",
        title: "Error de red",
        description: "No se pudo eliminar la tarea.",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="animate-drawer-in flex h-full w-full max-w-2xl flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/50 px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-300">
                {task.code}
              </span>
              <span
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-[10px]",
                  typeMeta.badgeClass
                )}
              >
                {typeMeta.label}
              </span>
              {task.assignedAgentId && (
                <span className="inline-flex items-center gap-1 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] text-cyan-200">
                  <Bot className="h-3 w-3" />
                  {assignedAgent?.name ?? task.assignedAgentId}
                  {assignedAgent?.role ? ` · ${assignedAgent.role}` : ""}
                </span>
              )}
            </div>
            <h2 className="mt-2 text-base font-semibold leading-snug text-zinc-100">
              {task.title}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!editingDetails && (
              <button
                type="button"
                onClick={startEditingDetails}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                title="Editar título, descripción y archivos planeados"
              >
                <Pencil className="h-3 w-3" />
                <span>Editar detalles</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Cerrar panel (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* PRIORITY INTERVENTION PANEL: BLOCKED */}
          {task.status === "blocked" && (
            <section className="rounded-xl border border-amber-500/50 bg-amber-950/25 p-4 shadow-lg shadow-amber-950/20">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Intervención Humana Requerida · Tarea Bloqueada</span>
              </div>

              <div className="mt-3 rounded-lg border border-amber-500/30 bg-zinc-950/80 p-3">
                <p className="text-[11px] font-medium text-amber-400/90">
                  Pregunta del agente:
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-amber-100">
                  {task.blockerQuestion || "Sin pregunta registrada."}
                </p>
              </div>

              <form onSubmit={handleResolveBlock} className="mt-3 space-y-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-200">
                    Tu respuesta para desbloquear *
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={humanAnswer}
                    onChange={(e) => setHumanAnswer(e.target.value)}
                    placeholder="Escribe la decisión, aclaración o instrucción concreta para el agente..."
                    className="w-full rounded-lg border border-amber-500/35 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <input
                    type="text"
                    value={resolveNote}
                    onChange={(e) => setResolveNote(e.target.value)}
                    placeholder="Nota adicional para handoffNotes (opcional)"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950/80 px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-amber-400/60"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-amber-200/75">
                    Devolverá la tarjeta automáticamente a{" "}
                    <strong className="text-amber-200">Listas (Ready)</strong>.
                  </span>
                  <button
                    type="submit"
                    disabled={resolvingBlock || !humanAnswer.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-50"
                  >
                    {resolvingBlock ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    Responder y Desbloquear
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* PRIORITY INTERVENTION PANEL: REVIEW */}
          {task.status === "review" && (
            <section className="rounded-xl border border-violet-500/50 bg-violet-950/25 p-4 shadow-lg shadow-violet-950/20">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-violet-300">
                <Eye className="h-4 w-4 shrink-0" />
                <span>Revisión Humana · Entrega Lista Para Aprobar</span>
              </div>

              <div className="mt-3 rounded-lg border border-violet-500/30 bg-zinc-950/80 p-3">
                <p className="text-[11px] font-medium text-violet-300/90">
                  Resumen de entrega del agente (completionSummary):
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-zinc-100">
                  {task.completionSummary ||
                    "El agente envió la tarea a revisión sin resumen escrito."}
                </p>
              </div>

              <div className="mt-3 space-y-2.5">
                <textarea
                  rows={2}
                  value={reviewFeedback}
                  onChange={(e) => setReviewFeedback(e.target.value)}
                  placeholder="Comentarios de aprobación o cambios solicitados (recomendado si pides cambios)..."
                  className="w-full rounded-lg border border-violet-500/30 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-violet-400"
                />

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={submittingReview !== null}
                    onClick={() => handleReviewAction("reject")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                  >
                    {submittingReview === "reject" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5" />
                    )}
                    Pedir Cambios → Ready
                  </button>

                  <button
                    type="button"
                    disabled={submittingReview !== null}
                    onClick={() => handleReviewAction("approve")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-50"
                  >
                    {submittingReview === "approve" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Aprobar → Completada
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Quick Controls Bar */}
          <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Estado
                </label>
                <select
                  disabled={updatingField}
                  value={pendingBlockStatus ? "blocked" : task.status}
                  onChange={(e) =>
                    handleStatusChange(e.target.value as TaskStatus)
                  }
                  className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-100 outline-none focus:border-cyan-500"
                >
                  {(Object.keys(STATUS_LABELS) as TaskStatus[]).map((st) => (
                    <option key={st} value={st}>
                      {STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Prioridad
                </label>
                <select
                  disabled={updatingField}
                  value={task.priority}
                  onChange={(e) =>
                    patchTask(
                      { priority: e.target.value as TaskPriority },
                      `Prioridad actualizada`
                    )
                  }
                  className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-100 outline-none focus:border-cyan-500"
                >
                  {(Object.keys(PRIORITY_META) as TaskPriority[]).map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_META[p].label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col justify-between">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Guardrail de Revisión
                </label>
                <button
                  type="button"
                  disabled={updatingField}
                  onClick={() =>
                    patchTask(
                      { requiresHumanReview: !task.requiresHumanReview },
                      task.requiresHumanReview
                        ? "Revisión humana desactivada"
                        : "Revisión humana activada"
                    )
                  }
                  className={cn(
                    "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition",
                    task.requiresHumanReview
                      ? "border-violet-500/45 bg-violet-500/15 text-violet-200"
                      : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                  )}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>
                    {task.requiresHumanReview
                      ? "Requiere aprobación"
                      : "Auto-completar"}
                  </span>
                </button>
              </div>
            </div>

            {/* Inline Blocker Question if user switches status to blocked */}
            {pendingBlockStatus && (
              <form
                onSubmit={handleConfirmInlineBlock}
                className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3"
              >
                <label className="block text-xs font-medium text-amber-200">
                  Indica la pregunta o motivo de bloqueo para mover a Bloqueadas:
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    required
                    autoFocus
                    value={inlineBlockerQuestion}
                    onChange={(e) => setInlineBlockerQuestion(e.target.value)}
                    placeholder="Ej: ¿Confirmamos esquema de migración?"
                    className="flex-1 rounded-md border border-amber-500/40 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-amber-400"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
                  >
                    Bloquear
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingBlockStatus(false)}
                    className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            )}

            {/* Delete Action Row */}
            <div className="mt-3 flex items-center justify-between border-t border-zinc-800/70 pt-2.5 text-[11px] text-zinc-500">
              <span className="font-mono">
                Actualizada {formatRelativeTime(task.updatedAt)}
              </span>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-zinc-400 transition hover:bg-rose-500/10 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Eliminar tarea
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className="text-rose-300">¿Eliminar {task.code}?</span>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleDeleteTask}
                    className="inline-flex items-center gap-1 rounded bg-rose-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                  >
                    {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Inline Editor for Title, Description & targetFiles */}
          {editingDetails && (
            <form
              onSubmit={handleSaveDetails}
              className="space-y-3 rounded-xl border border-cyan-500/40 bg-cyan-950/15 p-4 shadow-lg shadow-cyan-950/10"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cyan-300">
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Editando Detalles de {task.code}</span>
                </div>
                <span className="font-mono text-[10px] text-zinc-500">
                  Esc para cancelar
                </span>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                  Título *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={200}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-400"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                  Descripción y contexto técnico
                </label>
                <textarea
                  rows={4}
                  value={descriptionDraft}
                  onChange={(e) => setDescriptionDraft(e.target.value)}
                  placeholder="Describe alcance, restricciones técnicas o referencias para los agentes..."
                  className="w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-400"
                />
              </div>

              <div>
                <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                  <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                  <span>
                    Archivos Planeados — targetFiles (uno por línea o separados por coma)
                  </span>
                </label>
                <textarea
                  rows={3}
                  value={targetFilesDraft}
                  onChange={(e) => setTargetFilesDraft(e.target.value)}
                  placeholder={"src/components/KanbanBoard.tsx\nsrc/app/globals.css"}
                  className="w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-400"
                />
                {parsedDraftTargetFiles.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {parsedDraftTargetFiles.map((file) => (
                      <span
                        key={file}
                        className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
                      >
                        {file}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingDetails}
                  onClick={() => setEditingDetails(false)}
                  className="rounded-md border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingDetails || !titleDraft.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-cyan-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-300 disabled:opacity-50"
                >
                  {savingDetails && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Guardar cambios
                </button>
              </div>
            </form>
          )}

          {/* Description */}
          {!editingDetails && (
            <section>
              <div className="mb-1.5 flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Descripción
                </h3>
                <button
                  type="button"
                  onClick={startEditingDetails}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <Pencil className="h-2.5 w-2.5" />
                  Editar
                </button>
              </div>
              {task.description ? (
                <p className="whitespace-pre-wrap rounded-xl border border-zinc-800/70 bg-zinc-900/35 p-3.5 text-xs leading-relaxed text-zinc-200">
                  {task.description}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={startEditingDetails}
                  className="w-full rounded-xl border border-dashed border-zinc-800/80 bg-zinc-900/20 p-3 text-left text-xs text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
                >
                  Sin descripción — haz clic para añadir contexto técnico o archivos objetivo.
                </button>
              )}
            </section>
          )}

          {/* Interactive Acceptance Criteria Checklist */}
          <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Criterios de Aceptación
              </h3>
              <span className="font-mono text-xs text-zinc-400">
                {doneCriteria}/{totalCriteria} ({criteriaPct}%)
              </span>
            </div>

            {totalCriteria > 0 && (
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-300",
                    doneCriteria === totalCriteria
                      ? "bg-emerald-400"
                      : "bg-cyan-400"
                  )}
                  style={{ width: `${criteriaPct}%` }}
                />
              </div>
            )}

            <div className="mt-3 space-y-1.5">
              {task.acceptanceCriteria.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No hay criterios definidos aún. Añade al menos uno antes de pasar a Ready.
                </p>
              ) : (
                task.acceptanceCriteria.map((criterion) => (
                  <button
                    key={criterion.id}
                    type="button"
                    disabled={togglingCriterionId === criterion.id}
                    onClick={() =>
                      handleToggleCriterion(criterion.id, !criterion.done)
                    }
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-xs transition",
                      criterion.done
                        ? "border-emerald-500/25 bg-emerald-500/[0.06] text-zinc-400"
                        : "border-zinc-800/80 bg-zinc-950/70 text-zinc-200 hover:border-zinc-700"
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition",
                        criterion.done
                          ? "border-emerald-400 bg-emerald-500 text-zinc-950"
                          : "border-zinc-600 bg-zinc-900"
                      )}
                    >
                      {togglingCriterionId === criterion.id ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : criterion.done ? (
                        <Check className="h-3 w-3 stroke-[3]" />
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "leading-relaxed",
                        criterion.done && "line-through text-zinc-500"
                      )}
                    >
                      {criterion.label}
                    </span>
                  </button>
                ))
              )}
            </div>

            <form onSubmit={handleAddCriterion} className="mt-3 flex gap-2">
              <input
                type="text"
                value={newCriterionLabel}
                onChange={(e) => setNewCriterionLabel(e.target.value)}
                placeholder="Añadir nuevo criterio de aceptación..."
                className="flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={addingCriterion || !newCriterionLabel.trim()}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-50"
              >
                {addingCriterion ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                Añadir
              </button>
            </form>
          </section>

          {/* AI Technical Context */}
          <section className="space-y-3.5 rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Contexto Técnico IA
            </h3>

            {/* Target Files & Files Touched */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <FileCode2 className="h-3.5 w-3.5 text-zinc-500" />
                  <span>Archivos Planeados (targetFiles)</span>
                </div>
                {task.targetFiles.length === 0 ? (
                  <p className="text-[11px] text-zinc-600">Ninguno especificado</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {task.targetFiles.map((file) => (
                      <span
                        key={file}
                        className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-300"
                      >
                        {file}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <FileCheck2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Archivos Tocados (filesTouched)</span>
                </div>
                {task.filesTouched.length === 0 ? (
                  <p className="text-[11px] text-zinc-600">Aún sin modificaciones</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {task.filesTouched.map((file) => (
                      <span
                        key={file}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300"
                      >
                        {file}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Dependencies */}
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Link2 className="h-3.5 w-3.5 text-zinc-500" />
                <span>Dependencias ({task.dependsOnTaskIds.length})</span>
              </div>
              {task.dependsOnTaskIds.length === 0 ? (
                <p className="text-[11px] text-zinc-600">Sin dependencias previas</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {task.dependsOnTaskIds.map((depId) => {
                    const dep = taskMap.get(depId);
                    const isDone = dep?.status === "done";
                    return (
                      <button
                        key={depId}
                        type="button"
                        onClick={() => dep && onSelectTask(dep.id)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition",
                          isDone
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                            : "border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                        )}
                      >
                        {isDone ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <Clock className="h-3 w-3" />
                        )}
                        <span className="font-mono font-semibold">
                          {dep?.code ?? depId.slice(0, 8)}
                        </span>
                        {dep && (
                          <span className="max-w-[180px] truncate text-zinc-300">
                            {dep.title}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Previous Human Answer */}
            {task.humanAnswer && (
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
                <p className="text-[11px] font-medium text-emerald-300">
                  Última respuesta humana (humanAnswer):
                </p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-200">
                  {task.humanAnswer}
                </p>
              </div>
            )}

            {/* Completion Summary (when not already in review banner) */}
            {task.completionSummary && task.status !== "review" && (
              <div className="rounded-lg border border-cyan-500/25 bg-cyan-500/[0.06] p-3">
                <p className="text-[11px] font-medium text-cyan-300">
                  Resumen de finalización (completionSummary):
                </p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-200">
                  {task.completionSummary}
                </p>
              </div>
            )}

            {/* Handoff Notes (Editable / Appendable Log) */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <MessageSquare className="h-3.5 w-3.5 text-zinc-500" />
                  <span>Bitácora de Handoff (handoffNotes)</span>
                </div>
                {!editingHandoff && (
                  <button
                    type="button"
                    onClick={() => {
                      setHandoffDraft(task.handoffNotes ?? "");
                      setEditingHandoff(true);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <Pencil className="h-3 w-3" />
                    Editar
                  </button>
                )}
              </div>

              {editingHandoff ? (
                <div className="space-y-2">
                  <textarea
                    rows={5}
                    value={handoffDraft}
                    onChange={(e) => setHandoffDraft(e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-cyan-500"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingHandoff(false)}
                      className="rounded-md border border-zinc-800 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-900"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={savingNotes}
                      onClick={handleSaveFullHandoff}
                      className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-3 py-1 text-xs font-semibold text-zinc-950 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {savingNotes && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
                      Guardar bitácora
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-800/80 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap">
                    {task.handoffNotes?.trim() ? (
                      task.handoffNotes
                    ) : (
                      <span className="text-zinc-600">
                        Sin notas de bitácora registradas todavía.
                      </span>
                    )}
                  </div>

                  <form
                    onSubmit={handleAppendLogNote}
                    className="mt-2 flex gap-2"
                  >
                    <input
                      type="text"
                      value={appendLogNote}
                      onChange={(e) => setAppendLogNote(e.target.value)}
                      placeholder="Añadir instrucción o nota a la bitácora..."
                      className="flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
                    />
                    <button
                      type="submit"
                      disabled={savingNotes || !appendLogNote.trim()}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                    >
                      {savingNotes ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Send className="h-3 w-3" />
                      )}
                      Añadir nota
                    </button>
                  </form>
                </>
              )}
            </div>
          </section>

          {/* Task Event Timeline */}
          <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <History className="h-3.5 w-3.5 text-zinc-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  Historial de Eventos ({events.length})
                </h3>
              </div>
              {loadingEvents && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500" />
              )}
            </div>

            {events.length === 0 && !loadingEvents ? (
              <p className="text-xs text-zinc-500">
                Sin eventos registrados para esta tarea.
              </p>
            ) : (
              <ol className="relative space-y-3 border-l border-zinc-800 pl-4">
                {events.map((ev) => {
                  const meta = getEventMeta(ev.eventType);
                  return (
                    <li key={ev.id} className="relative">
                      <span
                        className={cn(
                          "absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-zinc-950",
                          ev.actorType === "agent"
                            ? "bg-cyan-400"
                            : "bg-zinc-400"
                        )}
                      />
                      <div className="rounded-lg border border-zinc-800/70 bg-zinc-950/75 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                "rounded border px-1.5 py-0.2 font-mono text-[10px]",
                                meta.badgeClass
                              )}
                            >
                              {meta.label}
                            </span>
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 rounded px-1.5 py-0.2 font-mono text-[10px]",
                                ev.actorType === "agent"
                                  ? "bg-cyan-500/10 text-cyan-300"
                                  : "bg-zinc-800 text-zinc-300"
                              )}
                            >
                              {ev.actorType === "agent" ? (
                                <Bot className="h-2.5 w-2.5" />
                              ) : (
                                <User className="h-2.5 w-2.5" />
                              )}
                              {ev.actorType === "agent" ? "Agente" : "Humano"} ·{" "}
                              {ev.actorId}
                            </span>
                          </div>
                          <span
                            className="font-mono text-[10px] text-zinc-500"
                            title={new Date(ev.createdAt).toLocaleString("es-ES")}
                          >
                            {formatClockTime(ev.createdAt)} ·{" "}
                            {formatRelativeTime(ev.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs text-zinc-200">
                          {summarizeEventPayload(ev)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
