import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { agents } from "@/db/schema";
import {
  registerAgentSchema,
  type RegisterAgentInput,
} from "@/lib/validations";
import { emitBoardEvent } from "@/server/events/sseBus";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import { serializeAgent } from "@/server/services/boardService";

export const GET = withMiddlewares(actorContextMiddleware)(async () => {
  const rows = await db
    .select()
    .from(agents)
    .orderBy(desc(agents.lastHeartbeatAt));

  return NextResponse.json({
    agents: rows.map(serializeAgent),
  });
});

export const POST = withMiddlewares<RegisterAgentInput>(
  actorContextMiddleware,
  validateBody(registerAgentSchema)
)(async (_req, ctx) => {
  const body = ctx.validatedBody;
  const now = new Date();

  const [existing] = await db
    .select()
    .from(agents)
    .where(eq(agents.id, body.id))
    .limit(1);

  const effectiveStatus =
    body.status ??
    (existing?.currentTaskId ? "working" : existing?.status ?? "idle");

  const [upserted] = await db
    .insert(agents)
    .values({
      id: body.id,
      name: body.name,
      role: body.role ?? "developer",
      status: effectiveStatus,
      lastHeartbeatAt: now,
    })
    .onConflictDoUpdate({
      target: agents.id,
      set: {
        name: body.name,
        role: body.role ?? "developer",
        status: effectiveStatus,
        lastHeartbeatAt: now,
      },
    })
    .returning();

  const isNewRegistration = !existing || ctx.autoCreatedAgentId === body.id;

  const agentDto = serializeAgent(upserted);

  emitBoardEvent({
    type: isNewRegistration ? "agent:registered" : "agent:heartbeat",
    agentId: agentDto.id,
    data: { agent: agentDto },
  });

  return NextResponse.json(
    { agent: agentDto },
    { status: isNewRegistration ? 201 : 200 }
  );
});
