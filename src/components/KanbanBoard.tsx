"use client";

import { useEffect, useMemo, useState } from "react";
import {
  DragDropContext,
  Draggable,
  Droppable,
  type DropResult,
} from "@hello-pangea/dnd";
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentDTO, TaskDTO, TaskStatus } from "@/types/kanban";
import { KANBAN_COLUMNS } from "./kanban-ui-utils";
import { TaskCard } from "./TaskCard";

interface KanbanBoardProps {
  allTasks: TaskDTO[];
  filteredTasks: TaskDTO[];
  agents: AgentDTO[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onOpenCreateInColumn: (status: TaskStatus) => void;
  onMoveTask: (params: {
    task: TaskDTO;
    destinationStatus: TaskStatus;
    newPosition: number;
  }) => void;
}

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

  const getPendingDepCodes = (task: TaskDTO): string[] => {
    if (!task.dependsOnTaskIds || task.dependsOnTaskIds.length === 0) return [];
    const codes: string[] = [];
    for (const depId of task.dependsOnTaskIds) {
      const dep = taskById.get(depId);
      if (dep && dep.status !== "done") {
        codes.push(dep.code);
      }
    }
    return codes;
  };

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

  const renderColumnShell = (
    col: (typeof KANBAN_COLUMNS)[number],
    colTasks: TaskDTO[],
    body: React.ReactNode,
    isDraggingOver = false
  ) => {
    const highlightBlocked = col.id === "blocked" && colTasks.length > 0;
    const highlightReview = col.id === "review" && colTasks.length > 0;

    return (
      <section
        key={col.id}
        className={cn(
          "flex h-full min-h-[540px] w-[300px] shrink-0 flex-col rounded-xl border transition-colors lg:w-[312px]",
          highlightBlocked
            ? "border-amber-500/45 bg-amber-950/[0.12]"
            : highlightReview
            ? "border-violet-500/45 bg-violet-950/[0.12]"
            : "border-zinc-800/80 bg-zinc-950/75",
          isDraggingOver && "border-cyan-500/60 bg-cyan-950/15"
        )}
      >
        {/* Column Header */}
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-t-xl border-b px-3 py-2.5",
            highlightBlocked
              ? "border-amber-500/30 bg-amber-500/[0.08]"
              : highlightReview
              ? "border-violet-500/30 bg-violet-500/[0.08]"
              : "border-zinc-800/80 bg-zinc-900/40"
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", col.dotClass)} />
            <h2 className="truncate text-xs font-semibold tracking-tight text-zinc-100">
              {col.title}
            </h2>
            <span
              className={cn(
                "rounded-full border px-1.5 py-0.2 font-mono text-[10px] font-medium",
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
              className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-100"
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
      <div className="flex flex-1 gap-3.5 overflow-x-auto p-4 lg:p-5">
        {KANBAN_COLUMNS.map((col) => {
          const colTasks = visibleByStatus[col.id];
          return renderColumnShell(
            col,
            colTasks,
            <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
              {colTasks.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  assignedAgent={
                    task.assignedAgentId
                      ? agentMap.get(task.assignedAgentId)
                      : undefined
                  }
                  pendingDependencyCodes={getPendingDepCodes(task)}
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
      <div className="flex flex-1 gap-3.5 overflow-x-auto p-4 lg:p-5">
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
                    className="flex-1 space-y-2.5 overflow-y-auto p-2.5"
                  >
                    {colTasks.length === 0 && !snapshot.isDraggingOver && (
                      <div className="flex h-24 flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800/80 px-3 text-center">
                        <span className="text-[11px] text-zinc-500">
                          {col.description}
                        </span>
                      </div>
                    )}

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
                              assignedAgent={
                                task.assignedAgentId
                                  ? agentMap.get(task.assignedAgentId)
                                  : undefined
                              }
                              pendingDependencyCodes={getPendingDepCodes(task)}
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
