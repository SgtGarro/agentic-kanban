export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly llmHint?: string;
  public readonly issues?: Array<{ path: string; message: string }>;
  public readonly details?: Record<string, unknown>;

  constructor(options: {
    message: string;
    status: number;
    code: string;
    llmHint?: string;
    issues?: Array<{ path: string; message: string }>;
    details?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = "AppError";
    this.status = options.status;
    this.code = options.code;
    this.llmHint = options.llmHint;
    this.issues = options.issues;
    this.details = options.details;
  }

  toJSON() {
    return {
      error: this.message,
      code: this.code,
      ...(this.llmHint ? { llmHint: this.llmHint } : {}),
      ...(this.issues ? { issues: this.issues } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
