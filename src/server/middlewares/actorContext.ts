import { sql } from "drizzle-orm";
import { db } from "@/db";
import { agents } from "@/db/schema";
import type { ActorType } from "@/types/kanban";
import type { Middleware } from "./pipeline";

export const actorContextMiddleware: Middleware = async (req, ctx, next) => {
  const rawActorType = req.headers.get("x-actor-type")?.trim().toLowerCase();
  const actorType: ActorType = rawActorType === "agent" ? "agent" : "human";

  const headerAgentId = req.headers.get("x-agent-id")?.trim();
  const headerAgentName = req.headers.get("x-agent-name")?.trim();
  const headerAgentRole = req.headers.get("x-agent-role")?.trim();
  const headerHumanId = req.headers.get("x-actor-id")?.trim();

  ctx.actorType = actorType;

  if (actorType === "agent") {
    ctx.actorId = headerAgentId || "agent-anonymous";
    ctx.agentName = headerAgentName || headerAgentId || "AI Agent";
    ctx.agentRole = headerAgentRole || "developer";

    if (headerAgentId) {
      const now = new Date();
      const updateSet: Record<string, unknown> = {
        lastHeartbeatAt: now,
      };
      if (headerAgentName) updateSet.name = headerAgentName;
      if (headerAgentRole) updateSet.role = headerAgentRole;

      const [upserted] = await db
        .insert(agents)
        .values({
          id: headerAgentId,
          name: headerAgentName || headerAgentId,
          role: headerAgentRole || "developer",
          status: "idle",
          lastHeartbeatAt: now,
        })
        .onConflictDoUpdate({
          target: agents.id,
          set: updateSet,
        })
        .returning({
          id: agents.id,
          wasInserted: sql<boolean>`(xmax = 0)`,
        });

      if (upserted?.wasInserted) {
        ctx.autoCreatedAgentId = headerAgentId;
      }
    }
  } else {
    ctx.actorId = headerHumanId || "human-user";
  }

  return next();
};
