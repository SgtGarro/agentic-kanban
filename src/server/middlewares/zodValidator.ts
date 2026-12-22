import type { ZodType } from "zod";
import { AppError } from "@/server/errors";
import type { Middleware } from "./pipeline";

interface ZodIssueLike {
  path: PropertyKey[];
  message: string;
}

function formatZodIssues(issues: ZodIssueLike[]) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join(".") : "_root",
    message: issue.message,
  }));
}

function buildLlmHint(
  formattedIssues: Array<{ path: string; message: string }>
): string {
  const summary = formattedIssues
    .map((i) => `${i.path}: ${i.message}`)
    .join("; ");
  return `Fix the following validation issue(s) and retry: ${summary}`;
}

export function validateBody<T>(schema: ZodType<T>): Middleware<T> {
  return async (req, ctx, next) => {
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      throw new AppError({
        status: 400,
        code: "INVALID_JSON",
        message: "Request body must be valid JSON.",
        llmHint:
          "Send a valid JSON payload with header 'Content-Type: application/json'.",
      });
    }

    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      const issues = formatZodIssues(parsed.error.issues);
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Request body failed schema validation.",
        issues,
        llmHint: buildLlmHint(issues),
      });
    }

    ctx.validatedBody = parsed.data;
    return next();
  };
}

export function validateQuery<T>(schema: ZodType<T>): Middleware<unknown, T> {
  return async (req, ctx, next) => {
    const queryObj: Record<string, string> = {};
    req.nextUrl.searchParams.forEach((value, key) => {
      queryObj[key] = value;
    });

    const parsed = schema.safeParse(queryObj);
    if (!parsed.success) {
      const issues = formatZodIssues(parsed.error.issues);
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Query parameters failed schema validation.",
        issues,
        llmHint: buildLlmHint(issues),
      });
    }

    ctx.validatedQuery = parsed.data;
    return next();
  };
}
