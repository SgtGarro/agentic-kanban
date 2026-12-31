"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CheckSquare,
  Eye,
  FileCheck2,
  FileCode2,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentDTO, TaskDTO } from "@/types/kanban";
import {
  getFileBasename,
  PRIORITY_META,
  TASK_TYPE_META,
} from "./kanban-ui-utils";

interface TaskCardProps {
  task: TaskDTO;
  allTasks: TaskDTO[];
  assignedAgent?: AgentDTO;
  isSelected?: boolean;
  isDragging?: boolean;
  onClick: () => void;
}

export function TaskCard({
  task,
  allTasks,
  assignedAgent,
  isSelected,
  isDragging,
  onClick,
}: TaskCardProps) {
  const priorityMeta = PRIORITY_META[task.priority];
  const typeMeta = TASK_TYPE_META[task.type];

  const totalCriteria = task.acceptanceCriteria.length;
  const doneCriteria = task.acceptanceCriteria.filter((c) => c.done).length;
  const criteriaPct =
    totalCriteria > 0 ? Math.round((doneCriteria / totalCriteria) * 100) : 0;

  // Verify real status of each dependency against allTasks
  const dependencyStatus = useMemo(() => {
    const depIds = task.dependsOnTaskIds ?? [];
    if (depIds.length === 0) {
      return { pending: [] as { code: string; title?: string }[], resolved: [] as { code: string; title?: string }[] };
    }
    const taskById = new Map(allTasks.map((t) => [t.id, t]));
    const pending: { code: string; title?: string }[] = [];
    const resolved: { code: string; title?: string }[] = [];

    for (const depId of depIds) {
      const dep = taskById.get(depId);
      if (dep && dep.status === "done") {
        resolved.push({ code: dep.code, title: dep.title });
      } else {
        pending.push({
          code: dep?.code ?? depId.slice(0, 8),
          title: dep?.title,
        });
      }
    }

    return { pending, resolved };
  }, [task.dependsOnTaskIds, allTasks]);

  // Unique files summary: prioritize filesTouched first, then targetFiles
  const fileSummary = useMemo(() => {
    const uniqueFiles = Array.from(
      new Set([...task.filesTouched, ...task.targetFiles])
    );
    if (uniqueFiles.length === 0) return null;

    const firstFile = uniqueFiles[0];
    const firstBasename = getFileBasename(firstFile);
    const extraCount = uniqueFiles.length - 1;
    const touchedCount = task.filesTouched.length;

    const tooltipLines: string[] = [];
    if (task.filesTouched.length > 0) {
      tooltipLines.push(
        `Tocados (${task.filesTouched.length}):\n${task.filesTouched
          .map((f) => `  • ${f}`)
          .join("\n")}`
      );
    }
    if (task.targetFiles.length > 0) {
      tooltipLines.push(
        `Planeados (${task.targetFiles.length}):\n${task.targetFiles
          .map((f) => `  • ${f}`)
          .join("\n")}`
      );
    }

    return {
      firstBasename,
      extraCount,
      touchedCount,
      totalCount: uniqueFiles.length,
      tooltip: tooltipLines.join("\n\n"),
    };
  }, [task.filesTouched, task.targetFiles]);

  const isActiveAgentTask =
    task.status === "in_progress" && Boolean(task.assignedAgentId);
  const isBlockedWithQuestion =
    task.status === "blocked" && Boolean(task.blockerQuestion);
  const isInReview = task.status === "review";

  const hasPendingDeps =
    dependencyStatus.pending.length > 0 && task.status !== "done";
  const hasAllDepsResolved =
    dependencyStatus.pending.length === 0 &&
    dependencyStatus.resolved.length > 0;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        "group relative cursor-pointer select-none rounded-lg border bg-zinc-900/85 p-2.5 text-left transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/70",
        isActiveAgentTask
          ? "agent-active-card border-cyan-500/50 bg-zinc-900/95"
          : isBlockedWithQuestion
          ? "border-amber-500/45 bg-amber-950/15 hover:border-amber-400/70"
          : isInReview
          ? "border-violet-500/40 bg-violet-950/15 hover:border-violet-400/70"
          : "border-zinc-800/90 hover:border-zinc-700 hover:bg-zinc-900",
        isSelected && "border-cyan-400/70 ring-2 ring-cyan-400/80",
        isDragging &&
          "rotate-[1deg] scale-[1.02] shadow-2xl shadow-black/70 ring-2 ring-cyan-500/70"
      )}
    >
      {/* Top Meta Row: Code, Type, Priority, Human Review Icon */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-mono text-[11px] font-semibold tracking-tight text-zinc-400 group-hover:text-zinc-200">
            {task.code}
          </span>
          <span
            className={cn(
              "truncate rounded border px-1.5 py-0.2 font-mono text-[10px]",
              typeMeta.badgeClass
            )}
          >
            {typeMeta.label}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {task.requiresHumanReview && (
            <span
              className="text-violet-400/90"
              title="Requiere revisión humana antes de completarse"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
          )}
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.2 text-[10px] font-medium",
              priorityMeta.badgeClass
            )}
          >
            <span
              className={cn("h-1.5 w-1.5 rounded-full", priorityMeta.dotClass)}
            />
            {priorityMeta.label}
          </span>
        </div>
      </div>

      {/* Title */}
      <h3 className="mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-zinc-100">
        {task.title}
      </h3>

      {/* Active AI Agent Pulsing Badge (in_progress) */}
      {isActiveAgentTask && (
        <div className="mt-2 flex items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[11px] text-cyan-200">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-400" />
          </span>
          <Bot className="h-3 w-3 shrink-0 text-cyan-300" />
          <span className="truncate font-medium">
            {assignedAgent?.name ?? task.assignedAgentId}
          </span>
          {assignedAgent?.role && (
            <span className="ml-auto shrink-0 font-mono text-[10px] text-cyan-300/80">
              {assignedAgent.role}
            </span>
          )}
        </div>
      )}

      {/* Blocked Question Callout */}
      {isBlockedWithQuestion && (
        <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] leading-relaxed text-amber-200">
          <div className="mb-0.5 flex items-center gap-1 font-semibold text-amber-300">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>Pregunta del agente</span>
          </div>
          <p className="line-clamp-3 text-amber-100/95">
            &ldquo;{task.blockerQuestion}&rdquo;
          </p>
        </div>
      )}

      {/* Review Indicator */}
      {isInReview && (
        <div className="mt-2 flex items-center gap-1.5 rounded-md border border-violet-500/35 bg-violet-500/12 px-2 py-1 text-[11px] font-medium text-violet-200">
          <Eye className="h-3.5 w-3.5 shrink-0 text-violet-300" />
          <span className="truncate">Esperando tu aprobación</span>
        </div>
      )}

      {/* Real Dependencies Status */}
      {hasPendingDeps && (
        <div
          className="mt-2 flex items-center gap-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200"
          title={`Dependencias pendientes:\n${dependencyStatus.pending
            .map((d) => `• ${d.code}${d.title ? ` — ${d.title}` : ""}`)
            .join("\n")}`}
        >
          <Lock className="h-3 w-3 shrink-0 text-amber-400" />
          <span className="truncate font-mono">
            Esperando {dependencyStatus.pending.map((d) => d.code).join(", ")}
          </span>
        </div>
      )}

      {hasAllDepsResolved && (
        <div
          className="mt-2 flex items-center gap-1.5 rounded border border-emerald-500/25 bg-emerald-500/[0.06] px-2 py-0.5 text-[10px] text-emerald-300/90"
          title={`Dependencias completadas:\n${dependencyStatus.resolved
            .map((d) => `✓ ${d.code}${d.title ? ` — ${d.title}` : ""}`)
            .join("\n")}`}
        >
          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
          <span className="truncate font-mono">
            ✓ Deps listas ({dependencyStatus.resolved.map((d) => d.code).join(", ")})
          </span>
        </div>
      )}

      {/* Footer: Criteria Progress Bar + File Preview + Assigned Agent (non-in_progress) */}
      {(totalCriteria > 0 ||
        fileSummary !== null ||
        (!isActiveAgentTask && task.assignedAgentId)) && (
        <div className="mt-2.5 space-y-1.5 border-t border-zinc-800/70 pt-2">
          {totalCriteria > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-400">
                <span className="inline-flex items-center gap-1">
                  <CheckSquare
                    className={cn(
                      "h-3 w-3",
                      doneCriteria === totalCriteria
                        ? "text-emerald-400"
                        : "text-zinc-500"
                    )}
                  />
                  <span
                    className={cn(
                      "font-mono",
                      doneCriteria === totalCriteria && "text-emerald-300"
                    )}
                  >
                    {doneCriteria}/{totalCriteria}
                  </span>
                </span>
                <span className="font-mono text-zinc-500">{criteriaPct}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-300",
                    doneCriteria === totalCriteria
                      ? "bg-gradient-to-r from-cyan-500 to-emerald-400"
                      : "bg-cyan-400"
                  )}
                  style={{ width: `${criteriaPct}%` }}
                />
              </div>
            </div>
          )}

          {(fileSummary !== null ||
            (!isActiveAgentTask && task.assignedAgentId)) && (
            <div className="flex items-center justify-between gap-1.5 text-[10px] text-zinc-400">
              {fileSummary ? (
                <div
                  className="flex min-w-0 items-center gap-1.5"
                  title={fileSummary.tooltip}
                >
                  <span
                    className={cn(
                      "inline-flex min-w-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px]",
                      fileSummary.touchedCount > 0
                        ? "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-200/90"
                        : "border-zinc-800 bg-zinc-950/70 text-zinc-400"
                    )}
                  >
                    {fileSummary.touchedCount > 0 ? (
                      <FileCheck2 className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
                    ) : (
                      <FileCode2 className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                    )}
                    <span className="truncate">{fileSummary.firstBasename}</span>
                    {fileSummary.extraCount > 0 && (
                      <span className="shrink-0 text-zinc-500">
                        +{fileSummary.extraCount}
                      </span>
                    )}
                  </span>

                  {fileSummary.touchedCount > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-cyan-300/90">
                      {fileSummary.touchedCount}{" "}
                      {fileSummary.touchedCount === 1 ? "tocado" : "tocados"}
                    </span>
                  )}
                </div>
              ) : (
                <span />
              )}

              {!isActiveAgentTask && task.assignedAgentId && (
                <span className="inline-flex max-w-[105px] shrink-0 items-center gap-1 truncate rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  <Bot className="h-2.5 w-2.5 shrink-0 text-zinc-400" />
                  <span className="truncate">
                    {assignedAgent?.name ?? task.assignedAgentId}
                  </span>
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
