import { NextResponse } from "next/server";
import { claimTaskSchema, type ClaimTaskInput } from "@/lib/validations";
import { AppError } from "@/server/errors";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import { claimNextTask } from "@/server/services/taskClaimService";

export const POST = withMiddlewares<ClaimTaskInput>(
  actorContextMiddleware,
  validateBody(claimTaskSchema)
)(async (_req, ctx) => {
  const body = ctx.validatedBody;
  const agentId =
    body.agentId || (ctx.actorType === "agent" ? ctx.actorId : undefined);

  if (!agentId) {
    throw new AppError({
      status: 422,
      code: "AGENT_ID_REQUIRED",
      message: "agentId is required to claim a task.",
      llmHint:
        "Include 'agentId' in the request body or set headers 'x-actor-type: agent' and 'x-agent-id'.",
    });
  }

  const result = await claimNextTask({
    projectId: body.projectId,
    projectSlug: body.projectSlug,
    agentId,
    agentName: body.agentName ?? ctx.agentName,
    agentRole: body.agentRole ?? ctx.agentRole,
    preferredTypes: body.preferredTypes,
    actorType: ctx.actorType,
  });

  return NextResponse.json(result);
});
