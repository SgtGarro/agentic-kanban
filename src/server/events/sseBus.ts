import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { BoardSSEEvent, BoardSSEEventType, TaskEventDTO } from "@/types/kanban";

const BOARD_EVENT_CHANNEL = "board-event";

type GlobalSSEState = {
  __kanbanSseEmitter?: EventEmitter;
};

const globalForSse = globalThis as unknown as GlobalSSEState;

function getEmitter(): EventEmitter {
  if (!globalForSse.__kanbanSseEmitter) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(200);
    globalForSse.__kanbanSseEmitter = emitter;
  }
  return globalForSse.__kanbanSseEmitter;
}

export interface EmitBoardEventInput {
  type: BoardSSEEventType;
  projectId?: string;
  taskId?: string;
  agentId?: string;
  event?: TaskEventDTO;
  data?: Record<string, unknown>;
}

export function emitBoardEvent(input: EmitBoardEventInput): BoardSSEEvent {
  const payload: BoardSSEEvent = {
    id: randomUUID(),
    type: input.type,
    projectId: input.projectId,
    taskId: input.taskId,
    agentId: input.agentId,
    event: input.event,
    data: input.data,
    timestamp: new Date().toISOString(),
  };

  getEmitter().emit(BOARD_EVENT_CHANNEL, payload);
  return payload;
}

export function subscribeBoardEvents(
  listener: (event: BoardSSEEvent) => void
): () => void {
  const emitter = getEmitter();
  emitter.on(BOARD_EVENT_CHANNEL, listener);
  return () => {
    emitter.off(BOARD_EVENT_CHANNEL, listener);
  };
}

export function getActiveSseListenerCount(): number {
  return getEmitter().listenerCount(BOARD_EVENT_CHANNEL);
}

export const sseBus = {
  emit: emitBoardEvent,
  subscribe: subscribeBoardEvents,
  listenerCount: getActiveSseListenerCount,
};
