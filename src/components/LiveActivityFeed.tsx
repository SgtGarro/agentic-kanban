"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, Terminal, User, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SSEConnectionStatus } from "@/hooks/useBoardSSE";
import type { TaskEventDTO } from "@/types/kanban";
import {
  formatClockTime,
  formatRelativeTime,
  getEventMeta,
  summarizeEventPayload,
} from "./kanban-ui-utils";

interface LiveActivityFeedProps {
  events: TaskEventDTO[];
  connectionStatus: SSEConnectionStatus;
  onSelectTask: (taskId: string) => void;
  onClose: () => void;
}

export function LiveActivityFeed({
  events,
  connectionStatus,
  onSelectTask,
  onClose,
}: LiveActivityFeedProps) {
  const [actorFilter, setActorFilter] = useState<"all" | "agent" | "human">(
    "all"
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  const filteredEvents = useMemo(() => {
    if (actorFilter === "all") return events;
    return events.filter((e) => e.actorType === actorFilter);
  }, [events, actorFilter]);

  return (
    <aside className="animate-drawer-in flex h-full w-full shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-950/95 transition-all duration-200 sm:w-80">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/50 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-cyan-400" />
          <div>
            <h2 className="text-xs font-semibold text-zinc-100">
              Actividad en Vivo
            </h2>
            <p className="font-mono text-[10px] text-zinc-500">
              {connectionStatus === "connected"
                ? "stream://sse · escuchando eventos"
                : "stream://sse · reconectando..."}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          title="Cerrar panel de actividad (A)"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 border-b border-zinc-800/70 bg-zinc-950 px-3 py-2 text-[11px]">
        {(
          [
            { id: "all", label: `Todos (${events.length})` },
            {
              id: "agent",
              label: `Agentes (${events.filter((e) => e.actorType === "agent").length})`,
            },
            {
              id: "human",
              label: `Humano (${events.filter((e) => e.actorType === "human").length})`,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActorFilter(tab.id)}
            className={cn(
              "rounded-md px-2 py-1 font-medium transition",
              actorFilter === tab.id
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-500 hover:text-zinc-300"
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Console Event Stream */}
      <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[11px]">
        {filteredEvents.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800/80 p-4 text-center text-zinc-500">
            <Terminal className="mb-2 h-5 w-5 text-zinc-600" />
            <p>Sin eventos registrados todavía.</p>
            <p className="mt-1 text-[10px] text-zinc-600">
              Las acciones de agentes MCP y cambios del tablero aparecerán aquí en tiempo real.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {filteredEvents.map((ev) => {
              const meta = getEventMeta(ev.eventType);
              const summary = summarizeEventPayload(ev);
              const code =
                ev.taskCode ??
                (typeof ev.payload?.code === "string" ? ev.payload.code : null);

              return (
                <div
                  key={ev.id}
                  className="rounded-lg border border-zinc-800/70 bg-zinc-900/45 p-2.5 transition hover:border-zinc-700/80 hover:bg-zinc-900/75"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded border px-1.5 py-0.2 text-[10px]",
                          meta.badgeClass
                        )}
                      >
                        {meta.label}
                      </span>

                      {code && ev.taskId ? (
                        <button
                          type="button"
                          onClick={() => onSelectTask(ev.taskId!)}
                          className="rounded bg-zinc-800 px-1.5 py-0.2 font-semibold text-cyan-300 transition hover:bg-cyan-500/20 hover:text-cyan-200"
                        >
                          {code}
                        </button>
                      ) : code ? (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.2 text-zinc-400">
                          {code}
                        </span>
                      ) : null}
                    </div>

                    <span
                      className="shrink-0 text-[10px] text-zinc-500"
                      title={new Date(ev.createdAt).toLocaleString("es-ES")}
                    >
                      {formatRelativeTime(ev.createdAt, nowMs)}
                    </span>
                  </div>

                  <p className="mt-1.5 font-sans text-[12px] leading-snug text-zinc-200">
                    {summary}
                  </p>

                  <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-500">
                    <span className="inline-flex items-center gap-1">
                      {ev.actorType === "agent" ? (
                        <Bot className="h-3 w-3 text-cyan-400" />
                      ) : (
                        <User className="h-3 w-3 text-zinc-400" />
                      )}
                      <span
                        className={
                          ev.actorType === "agent"
                            ? "text-cyan-300/90"
                            : "text-zinc-400"
                        }
                      >
                        {ev.actorId}
                      </span>
                    </span>
                    <span>{formatClockTime(ev.createdAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
