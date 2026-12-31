import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { slugify } from "@/lib/utils";
import {
  createProjectSchema,
  type CreateProjectInput,
} from "@/lib/validations";
import { actorContextMiddleware } from "@/server/middlewares/actorContext";
import { recordAuditAndEmit } from "@/server/middlewares/auditStream";
import { withMiddlewares } from "@/server/middlewares/pipeline";
import { validateBody } from "@/server/middlewares/zodValidator";
import {
  getBoardSnapshot,
  serializeProject,
} from "@/server/services/boardService";

export const GET = withMiddlewares(actorContextMiddleware)(async (req) => {
  const projectId = req.nextUrl.searchParams.get("projectId") ?? undefined;
  const projectSlug = req.nextUrl.searchParams.get("projectSlug") ?? undefined;

  const allProjects = await db
    .select()
    .from(projects)
    .orderBy(asc(projects.createdAt));

  const projectDtos = allProjects.map(serializeProject);

  if (projectId || projectSlug) {
    const board = await getBoardSnapshot(db, { projectId, projectSlug });
    return NextResponse.json({
      projects: projectDtos,
      board,
    });
  }

  return NextResponse.json({
    projects: projectDtos,
  });
});

export const POST = withMiddlewares<CreateProjectInput>(
  actorContextMiddleware,
  validateBody(createProjectSchema)
)(async (_req, ctx) => {
  const body = ctx.validatedBody;
  const baseSlug = body.slug || slugify(body.name) || `project-${Date.now()}`;
  let slug = baseSlug;

  // If slug was auto-generated and already exists, append a random unique suffix
  if (!body.slug) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.slug, slug))
        .limit(1);
      if (existing.length === 0) {
        break;
      }
      slug = `${baseSlug}-${randomUUID().slice(0, 6)}`;
    }
  }

  const [created] = await db
    .insert(projects)
    .values({
      name: body.name,
      slug,
      repoPath: body.repoPath ?? null,
      wipLimitPerAgent: body.wipLimitPerAgent ?? 1,
    })
    .returning();

  const projectDto = serializeProject(created);

  await recordAuditAndEmit(db, {
    projectId: created.id,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    eventType: "PROJECT_CREATED",
    sseType: "project:created",
    payload: {
      name: projectDto.name,
      slug: projectDto.slug,
      wipLimitPerAgent: projectDto.wipLimitPerAgent,
    },
  });

  return NextResponse.json({ project: projectDto }, { status: 201 });
});
