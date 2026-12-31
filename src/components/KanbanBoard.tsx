"use client";

import { useEffect, useMemo, useState } from "react";
import {
  DragDropContext,
  Draggable,
  Droppable,
  type DropResult,
} from "@hello-pangea/dnd";
import {
  CheckCircle2,
  Cpu,
  Eye,
  Inbox,
  Plus,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentDTO, TaskDTO, TaskStatus } from "@/types/kanban";
import { KANBAN_COLUMNS } from "./kanban-ui-utils";
import { TaskCard } from "./TaskCard";

interface KanbanBoardProps {
  allTasks: TaskDTO[];
  filteredTasks: TaskDTO[];
  agents: AgentDTO[];
  selectedTaskId: string | null;
  highlightedColumn: TaskStatus | null;
  onSelectTask: (taskId: string) => void;
  onOpenCreateInColumn: (status: TaskStatus) => void;
  onMoveTask: (params: {
    task: TaskDTO;
    destinationStatus: TaskStatus;
    newPosition: number;
  }) => void;
}

const COLUMN_EMPTY_ICONS: Record<
  TaskStatus,
  React.ComponentType<{ className?: string }>
> = {
  backlog: Inbox,
  ready: Sparkles,
  in_progress: Cpu,
  blocked: ShieldCheck,
  review: Eye,
  done: CheckCircle2,
};

function computeDropPosition(
  destColumnTasks: TaskDTO[],
  destIndex: number
): number {
  if (destColumnTasks.length === 0) {
    return 1000;
  }
  if (destIndex <= 0) {
    return destColumnTasks[0].position - 1000;
  }
  if (destIndex >= destColumnTasks.length) {
    return destColumnTasks[destColumnTasks.length - 1].position + 1000;
  }
  const prev = destColumnTasks[destIndex - 1];
  const next = destColumnTasks[destIndex];
  const mid = (prev.position + next.position) / 2;
  if (!Number.isFinite(mid) || mid === prev.position || mid === next.position) {
    return prev.position + 1;
  }
  return mid;
}

export function KanbanBoard({
  allTasks,
  filteredTasks,
  agents,
  selectedTaskId,
  highlightedColumn,
  onSelectTask,
  onOpenCreateInColumn,
  onMoveTask,
}: KanbanBoardProps) {
  // Ensure @hello-pangea/dnd only activates after client mount to avoid React 19 / Next.js SSR hydration mismatches
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => {
    setIsMounted(true);
  }, []);

  const agentMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents]
  );

  const taskById = useMemo(
    () => new Map(allTasks.map((t) => [t.id, t])),
    [allTasks]
  );

  const visibleByStatus = useMemo(() => {
    const map: Record<TaskStatus, TaskDTO[]> = {
      backlog: [],
      ready: [],
      in_progress: [],
      blocked: [],
      review: [],
      done: [],
    };
    for (const task of filteredTasks) {
      map[task.status].push(task);
    }
    for (const status of Object.keys(map) as TaskStatus[]) {
      map[status].sort((a, b) => a.position - b.position);
    }
    return map;
  }, [filteredTasks]);

  const handleDragEnd = (result: DropResult) => {
    const { destination, source, draggableId } = result;
    if (!destination) return;
    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    const draggedTask = taskById.get(draggableId);
    if (!draggedTask) return;

    const destStatus = destination.droppableId as TaskStatus;
    const destVisible = visibleByStatus[destStatus].filter(
      (t) => t.id !== draggedTask.id
    );

    const newPosition = computeDropPosition(destVisible, destination.index);

    onMoveTask({
      task: draggedTask,
      destinationStatus: destStatus,
      newPosition,
    });
  };

  const renderEmptyState = (col: (typeof KANBAN_COLUMNS)[number]) => {
    const Icon = COLUMN_EMPTY_ICONS[col.id];
    const canQuickCreate = col.id === "backlog" || col.id === "ready";

    return (
      <div className="flex min-h-[148px] flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800/80 bg-zinc-900/20 px-3 py-5 text-center">
        <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800/90 bg-zinc-900/80 text-zinc-500">
          <Icon className="h-4 w-4" />
        </div>
        <p className="text-[11px] font-medium text-zinc-400">{col.emptyTitle}</p>
        <p className="mt-0.5 max-w-[180px] text-[10.5px] leading-snug text-zinc-600">
          {col.description}
        </p>
        {canQuickCreate && (
          <button
            type="button"
            onClick={() => onOpenCreateInColumn(col.id)}
            className="mt-3 inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Plus className="h-3 w-3" />
            Crear tarea
          </button>
        )}
      </div>
    );
  };

  const renderColumnShell = (
    col: (typeof KANBAN_COLUMNS)[number],
    colTasks: TaskDTO[],
    body: React.ReactNode,
    isDraggingOver = false
  ) => {
    const highlightBlocked = col.id === "blocked" && colTasks.length > 0;
    const highlightReview = col.id === "review" && colTasks.length > 0;
    const isFocusedColumn = highlightedColumn === col.id;

    return (
      <section
        id={`kanban-col-${col.id}`}
        key={col.id}
        className={cn(
          "flex h-full min-h-[460px] min-w-[232px] flex-1 flex-col rounded-xl border border-t-2 transition-colors",
          highlightBlocked
            ? "border-amber-500/40 bg-amber-950/[0.12]"
            : highlightReview
            ? "border-violet-500/40 bg-violet-950/[0.12]"
            : "border-zinc-800/80 bg-zinc-950/75",
          col.topBorderClass,
          isDraggingOver && "border-cyan-500/60 bg-cyan-950/15",
          isFocusedColumn && "column-focus-pulse"
        )}
      >
        {/* Column Header */}
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-t-[10px] border-b px-2.5 py-2",
            highlightBlocked
              ? "border-amber-500/30 bg-amber-500/[0.08]"
              : highlightReview
              ? "border-violet-500/30 bg-violet-500/[0.08]"
              : "border-zinc-800/80 bg-zinc-900/40"
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", col.dotClass)} />
            <h2 className="truncate text-xs font-semibold tracking-tight text-zinc-100">
              {col.title}
            </h2>
            <span
              className={cn(
                "shrink-0 rounded-full border px-1.5 py-0.2 font-mono text-[10px] font-medium",
                col.badgeClass
              )}
            >
              {colTasks.length}
            </span>
          </div>

          {(col.id === "backlog" || col.id === "ready") && (
            <button
              type="button"
              onClick={() => onOpenCreateInColumn(col.id)}
              className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-100"
              title={`Crear tarea en ${col.title}`}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Cards Area */}
        {body}
      </section>
    );
  };

  if (!isMounted) {
    return (
      <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto p-3 lg:px-4 lg:py-3.5">
        {KANBAN_COLUMNS.map((col) => {
          const colTasks = visibleByStatus[col.id];
          return renderColumnShell(
            col,
            colTasks,
            <div className="flex-1 space-y-2 overflow-y-auto p-2">
              {colTasks.length === 0
                ? renderEmptyState(col)
                : colTasks.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      allTasks={allTasks}
                      assignedAgent={
                        task.assignedAgentId
                          ? agentMap.get(task.assignedAgentId)
                          : undefined
                      }
                      isSelected={selectedTaskId === task.id}
                      onClick={() => onSelectTask(task.id)}
                    />
                  ))}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <DragDropContext onDragEnd={handleDragEnd}>
      <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto p-3 lg:px-4 lg:py-3.5">
        {KANBAN_COLUMNS.map((col) => {
          const colTasks = visibleByStatus[col.id];
          return (
            <Droppable key={col.id} droppableId={col.id}>
              {(provided, snapshot) =>
                renderColumnShell(
                  col,
                  colTasks,
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className="flex-1 space-y-2 overflow-y-auto p-2"
                  >
                    {colTasks.length === 0 &&
                      !snapshot.isDraggingOver &&
                      renderEmptyState(col)}

                    {colTasks.map((task, index) => (
                      <Draggable
                        key={task.id}
                        draggableId={task.id}
                        index={index}
                      >
                        {(dragProvided, dragSnapshot) => (
                          <div
                            ref={dragProvided.innerRef}
                            {...dragProvided.draggableProps}
                            {...dragProvided.dragHandleProps}
                            style={dragProvided.draggableProps.style}
                          >
                            <TaskCard
                              task={task}
                              allTasks={allTasks}
                              assignedAgent={
                                task.assignedAgentId
                                  ? agentMap.get(task.assignedAgentId)
                                  : undefined
                              }
                              isSelected={selectedTaskId === task.id}
                              isDragging={dragSnapshot.isDragging}
                              onClick={() => onSelectTask(task.id)}
                            />
                          </div>
                        )}
                      </Draggable>
                    ))}
                    {provided.placeholder}
                  </div>,
                  snapshot.isDraggingOver
                )
              }
            </Droppable>
          );
        })}
      </div>
    </DragDropContext>
  );
}
