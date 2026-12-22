import { db, type DbOrTx } from "@/db";
import { taskEvents } from "@/db/schema";
import { emitBoardEvent } from "@/server/events/sseBus";
import type {
  ActorType,
  BoardSSEEventType,
  TaskEventDTO,
} from "@/types/kanban";
import type { Middleware } from "./pipeline";

export interface AuditEventInput {
  projectId: string;
  taskId?: string | null;
  taskCode?: string | null;
  actorType: ActorType;
  actorId: string;
  eventType: string;
  sseType: BoardSSEEventType;
  payload?: Record<string, unknown>;
  agentId?: string;
}

export async function recordAuditAndEmit(
  dbOrTx: DbOrTx,
  input: AuditEventInput
): Promise<TaskEventDTO> {
  const [inserted] = await dbOrTx
    .insert(taskEvents)
    .values({
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      actorType: input.actorType,
      actorId: input.actorId,
      eventType: input.eventType,
      payload: input.payload ?? {},
    })
    .returning();

  const eventDto: TaskEventDTO = {
    id: inserted.id,
    projectId: inserted.projectId,
    taskId: inserted.taskId,
    taskCode: input.taskCode ?? null,
    actorType: inserted.actorType,
    actorId: inserted.actorId,
    eventType: inserted.eventType,
    payload: inserted.payload ?? {},
    createdAt: inserted.createdAt.toISOString(),
  };

  emitBoardEvent({
    type: input.sseType,
    projectId: input.projectId,
    taskId: input.taskId ?? undefined,
    agentId: input.agentId,
    event: eventDto,
    data: input.payload,
  });

  return eventDto;
}

export const auditStreamMiddleware: Middleware = async (req, ctx, next) => {
  const response = await next();

  if (response.ok && ctx.auditEntries.length > 0) {
    for (const entry of ctx.auditEntries) {
      await recordAuditAndEmit(db, {
        projectId: entry.projectId,
        taskId: entry.taskId ?? null,
        taskCode: entry.taskCode ?? null,
        actorType: ctx.actorType,
        actorId: ctx.actorId,
        eventType: entry.eventType,
        sseType: entry.sseType,
        payload: entry.payload,
        agentId: entry.agentId,
      });
    }
  }

  return response;
};
