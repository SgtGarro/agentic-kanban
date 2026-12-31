"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FileCode2,
  Link2,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  TaskDTO,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/types/kanban";
import {
  extractApiError,
  PRIORITY_META,
  STATUS_LABELS,
  TASK_TYPE_META,
} from "./kanban-ui-utils";

interface CreateTaskModalProps {
  open: boolean;
  projectId: string | null;
  initialStatus: TaskStatus;
  existingTasks: TaskDTO[];
  onClose: () => void;
  onCreated: (task: TaskDTO) => void;
  onNotify: (toast: {
    type: "success" | "error" | "info";
    title: string;
    description?: string;
  }) => void;
}

export function CreateTaskModal({
  open,
  projectId,
  initialStatus,
  existingTasks,
  onClose,
  onCreated,
  onNotify,
}: CreateTaskModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TaskStatus>(initialStatus);
  const [type, setType] = useState<TaskType>("feature");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [requiresHumanReview, setRequiresHumanReview] = useState(false);
  const [criteria, setCriteria] = useState<string[]>([""]);
  const [targetFilesRaw, setTargetFilesRaw] = useState("");
  const [dependsOnIds, setDependsOnIds] = useState<string[]>([]);
  const [depSearch, setDepSearch] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStatus(
        initialStatus === "backlog" || initialStatus === "ready"
          ? initialStatus
          : "ready"
      );
      setTitle("");
      setDescription("");
      setType("feature");
      setPriority("medium");
      setRequiresHumanReview(false);
      setCriteria([""]);
      setTargetFilesRaw("");
      setDependsOnIds([]);
      setDepSearch("");
      setFormError(null);
    }
  }, [open, initialStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!submitting) onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, submitting, onClose]);

  const parsedTargetFiles = useMemo(() => {
    return Array.from(
      new Set(
        targetFilesRaw
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }, [targetFilesRaw]);

  const filteredDependencies = useMemo(() => {
    const q = depSearch.trim().toLowerCase();
    if (!q) return existingTasks;
    return existingTasks.filter(
      (t) =>
        t.code.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)
    );
  }, [existingTasks, depSearch]);

  if (!open) return null;

  const nonEmptyCriteria = criteria.map((c) => c.trim()).filter(Boolean);

  const toggleDependency = (id: string) => {
    setDependsOnIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError("El título de la tarea es obligatorio.");
      return;
    }

    if (status === "ready" && nonEmptyCriteria.length === 0) {
      setFormError(
        "Para crear una tarea directamente en 'Listas (Ready)' debes añadir al menos un criterio de aceptación."
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(projectId ? { projectId } : {}),
          title: title.trim(),
          description: description.trim(),
          status,
          type,
          priority,
          requiresHumanReview,
          acceptanceCriteria: nonEmptyCriteria,
          targetFiles: parsedTargetFiles,
          dependsOnTaskIds: dependsOnIds,
        }),
      });

      if (!res.ok) {
        const msg = await extractApiError(res, "No se pudo crear la tarea");
        setFormError(msg);
        return;
      }

      const data = (await res.json()) as { task: TaskDTO };
      onNotify({
        type: "success",
        title: `Tarea ${data.task.code} creada`,
        description: `Añadida a ${STATUS_LABELS[data.task.status]}.`,
      });
      onCreated(data.task);
      onClose();
    } catch {
      setFormError("Error de red al intentar crear la tarea.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Nueva Tarea en el Tablero
            </h2>
            <p className="text-[11px] text-zinc-500">
              Define criterios claros y archivos objetivo para que los agentes operen sin colisiones.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          {formError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {formError}
            </div>
          )}

          {/* Title */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Título *
            </label>
            <input
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej: Implementar endpoint de webhooks firmados con HMAC"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
            />
          </div>

          {/* Description */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Descripción y contexto técnico
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Especifica alcance, restricciones, contratos esperados o referencias útiles para el agente..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
            />
          </div>

          {/* Row: Column, Type, Priority */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Columna inicial
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 outline-none focus:border-cyan-500"
              >
                <option value="backlog">Backlog</option>
                <option value="ready">Listas (Ready)</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Tipo
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as TaskType)}
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-cyan-500"
              >
                {(Object.keys(TASK_TYPE_META) as TaskType[]).map((t) => (
                  <option key={t} value={t}>
                    {TASK_TYPE_META[t].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Prioridad
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 outline-none focus:border-cyan-500"
              >
                {(Object.keys(PRIORITY_META) as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Human Review Gate Toggle */}
          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800/90 bg-zinc-900/50 px-3 py-2.5">
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className={cn(
                  "h-4 w-4",
                  requiresHumanReview ? "text-violet-400" : "text-zinc-500"
                )}
              />
              <div>
                <span className="block text-xs font-medium text-zinc-200">
                  Requiere revisión humana (requiresHumanReview)
                </span>
                <span className="text-[11px] text-zinc-500">
                  El agente deberá enviarla a &quot;En Revisión&quot; y esperar tu aprobación para pasar a Completadas.
                </span>
              </div>
            </div>
            <input
              type="checkbox"
              checked={requiresHumanReview}
              onChange={(e) => setRequiresHumanReview(e.target.checked)}
              className="h-4 w-4 accent-violet-500"
            />
          </label>

          {/* Dynamic Acceptance Criteria */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-zinc-300">
                Criterios de Aceptación{" "}
                {status === "ready" ? (
                  <span className="text-amber-300">(mín. 1 requerido para Ready)</span>
                ) : (
                  <span className="text-zinc-500">(recomendado)</span>
                )}
              </label>
              <button
                type="button"
                onClick={() => setCriteria((prev) => [...prev, ""])}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-cyan-300 hover:bg-cyan-500/10"
              >
                <Plus className="h-3 w-3" />
                Añadir criterio
              </button>
            </div>

            <div className="space-y-2">
              {criteria.map((val, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="w-5 text-right font-mono text-[11px] text-zinc-500">
                    {idx + 1}.
                  </span>
                  <input
                    type="text"
                    value={val}
                    onChange={(e) => {
                      const next = [...criteria];
                      next[idx] = e.target.value;
                      setCriteria(next);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        setCriteria((prev) => [...prev, ""]);
                      }
                    }}
                    placeholder="Ej: Tests unitarios verdes y cobertura del caso de error 401"
                    className="flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
                  />
                  {criteria.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setCriteria((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-300"
                      title="Quitar criterio"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Target Files */}
          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-zinc-300">
              <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
              <span>Archivos Objetivo — targetFiles (separados por coma o línea)</span>
            </label>
            <textarea
              rows={2}
              value={targetFilesRaw}
              onChange={(e) => setTargetFilesRaw(e.target.value)}
              placeholder={"src/app/api/webhooks/route.ts\nsrc/lib/hmac.ts"}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
            />
            {parsedTargetFiles.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {parsedTargetFiles.map((f) => (
                  <span
                    key={f}
                    className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300"
                  >
                    {f}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Optional Dependencies */}
          {existingTasks.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                  <Link2 className="h-3.5 w-3.5 text-zinc-400" />
                  <span>
                    Dependencias opcionales ({dependsOnIds.length} seleccionada
                    {dependsOnIds.length === 1 ? "" : "s"})
                  </span>
                </label>
                <input
                  type="text"
                  value={depSearch}
                  onChange={(e) => setDepSearch(e.target.value)}
                  placeholder="Filtrar KAN-..."
                  className="h-6 w-36 rounded border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-cyan-500"
                />
              </div>

              <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
                {filteredDependencies.length === 0 ? (
                  <p className="py-2 text-center text-[11px] text-zinc-500">
                    Sin coincidencias
                  </p>
                ) : (
                  filteredDependencies.map((t) => {
                    const checked = dependsOnIds.includes(t.id);
                    return (
                      <label
                        key={t.id}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs transition",
                          checked
                            ? "bg-cyan-500/15 text-cyan-100"
                            : "text-zinc-300 hover:bg-zinc-800/70"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDependency(t.id)}
                          className="accent-cyan-500"
                        />
                        <span className="font-mono text-[11px] font-semibold text-cyan-300">
                          {t.code}
                        </span>
                        <span className="truncate">{t.title}</span>
                        <span className="ml-auto shrink-0 font-mono text-[10px] text-zinc-500">
                          {t.status}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 pt-3">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-zinc-800 px-3.5 py-2 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Crear Tarea
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
