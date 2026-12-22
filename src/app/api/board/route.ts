import { NextResponse } from "next/server";
import { db } from "@/db";
import { boardQuerySchema } from "@/lib/validations";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateQuery } from "@/server/middlewares/zodValidator";
import { getBoardSnapshot } from "@/server/services/boardService";

export const dynamic = "force-dynamic";

export const GET = withMiddlewares<
  unknown,
  { projectId?: string; projectSlug?: string; eventLimit: number }
>(
  actorContextMiddleware,
  validateQuery(boardQuerySchema)
)(async (_req, ctx) => {
  const snapshot = await getBoardSnapshot(db, {
    projectId: ctx.validatedQuery.projectId,
    projectSlug: ctx.validatedQuery.projectSlug,
    eventLimit: ctx.validatedQuery.eventLimit,
  });

  return NextResponse.json(snapshot);
});
