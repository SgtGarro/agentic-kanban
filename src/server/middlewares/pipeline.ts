import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { ActorType, BoardSSEEventType } from "@/types/kanban";
import { AppError, isAppError } from "@/server/errors";

export interface PendingAuditEntry {
  projectId: string;
  taskId?: string | null;
  taskCode?: string | null;
  eventType: string;
  sseType: BoardSSEEventType;
  payload?: Record<string, unknown>;
  agentId?: string;
}

export interface RequestContext<
  TBody = unknown,
  TQuery = Record<string, string | undefined>,
> {
  requestId: string;
  startTime: number;
  actorType: ActorType;
  actorId: string;
  agentName?: string;
  agentRole?: string;
  autoCreatedAgentId?: string;
  params: Record<string, string>;
  validatedBody: TBody;
  validatedQuery: TQuery;
  auditEntries: PendingAuditEntry[];
}

export type RouteHandler<
  TBody = unknown,
  TQuery = Record<string, string | undefined>,
> = (
  req: NextRequest,
  ctx: RequestContext<TBody, TQuery>
) => Promise<Response>;

export type Middleware<
  TBody = unknown,
  TQuery = Record<string, string | undefined>,
> = (
  req: NextRequest,
  ctx: RequestContext<TBody, TQuery>,
  next: () => Promise<Response>
) => Promise<Response>;

type NextRouteContext = {
  params?: Promise<Record<string, string>> | Record<string, string>;
};

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof record.code === "string") return record.code;
  if (record.cause && typeof record.cause.code === "string") {
    return record.cause.code;
  }
  return undefined;
}

function handleError(error: unknown, requestId: string): Response {
  if (isAppError(error)) {
    return NextResponse.json(
      {
        ...error.toJSON(),
        requestId,
      },
      { status: error.status }
    );
  }

  const pgCode = getPgErrorCode(error);
  if (pgCode === "23505") {
    return NextResponse.json(
      {
        error: "A resource with the same unique key already exists.",
        code: "UNIQUE_CONFLICT",
        llmHint:
          "Use a different unique identifier (e.g. slug or task code) or fetch the existing record first.",
        requestId,
      },
      { status: 409 }
    );
  }

  if (pgCode === "22P02") {
    return NextResponse.json(
      {
        error: "Invalid identifier format (expected UUID).",
        code: "INVALID_IDENTIFIER",
        llmHint:
          "Ensure IDs passed in path parameters or request body are valid UUID strings.",
        requestId,
      },
      { status: 400 }
    );
  }

  if (pgCode === "23503") {
    return NextResponse.json(
      {
        error: "Referenced entity does not exist.",
        code: "FOREIGN_KEY_VIOLATION",
        llmHint:
          "Verify that projectId, assignedAgentId, and dependsOnTaskIds reference existing records.",
        requestId,
      },
      { status: 404 }
    );
  }

  console.error(`[API Error][${requestId}]`, error);
  return NextResponse.json(
    {
      error: "Internal server error",
      code: "INTERNAL_SERVER_ERROR",
      requestId,
    },
    { status: 500 }
  );
}

export function withMiddlewares<
  TBody = unknown,
  TQuery = Record<string, string | undefined>,
>(...middlewares: Array<Middleware<any, any>>) {
  return (handler: RouteHandler<TBody, TQuery>) => {
    return async (
      req: NextRequest,
      routeContext?: NextRouteContext
    ): Promise<Response> => {
      const requestId = randomUUID();
      const resolvedParams = routeContext?.params
        ? await routeContext.params
        : {};

      const ctx: RequestContext<TBody, TQuery> = {
        requestId,
        startTime: Date.now(),
        actorType: "human",
        actorId: "human-user",
        params: resolvedParams,
        validatedBody: undefined as TBody,
        validatedQuery: {} as TQuery,
        auditEntries: [],
      };

      const dispatch = async (index: number): Promise<Response> => {
        if (index < middlewares.length) {
          const mw = middlewares[index];
          return mw(req, ctx, () => dispatch(index + 1));
        }
        return handler(req, ctx);
      };

      try {
        const response = await dispatch(0);
        return response;
      } catch (error) {
        return handleError(error, requestId);
      }
    };
  };
}

export { AppError };
