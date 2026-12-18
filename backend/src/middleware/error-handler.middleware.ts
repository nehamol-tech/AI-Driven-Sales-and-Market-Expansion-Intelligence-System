import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { ApiErrorResponse } from "@ai-sales/shared";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { redactSecrets } from "../lib/public-errors.js";

export const INTERNAL_ERROR_MESSAGE = "Internal server error";

/**
 * Centralized error handler — the same in every environment (development
 * included): clients never receive stack traces, SQL/Prisma errors,
 * filesystem paths, credentials or other internal exception text.
 *
 * - Intentional 4xx `AppError`s keep their app-written message and details
 *   (validation problems, "not found", …) — those are written for users.
 * - Everything else (unexpected exceptions, 5xx) gets a fixed message and a
 *   random request id; the server log carries the redacted detail under the
 *   same id so a reported error can be traced.
 */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError && err.statusCode < 500) {
    const body: ApiErrorResponse = {
      error: {
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  // express.json() body errors: fixed text, never the parser's message (it can quote the body).
  const bodyError = bodyParserStatus(err);
  if (bodyError) {
    res.status(bodyError.status).json({ error: { message: bodyError.message } } satisfies ApiErrorResponse);
    return;
  }

  const requestId = randomUUID();
  const error = err instanceof Error ? err : new Error(typeof err === "string" ? err : "Unknown error");
  logger.error("Unhandled error", {
    requestId,
    method: req.method,
    path: req.path,
    name: error.name,
    message: redactSecrets(error.message),
    stack: error.stack ? redactSecrets(error.stack) : undefined,
  });

  const status = err instanceof AppError ? err.statusCode : 500;
  res.setHeader("X-Request-Id", requestId);
  res.status(status).json({ error: { message: INTERNAL_ERROR_MESSAGE, requestId } } satisfies ApiErrorResponse);
}

function bodyParserStatus(err: unknown): { status: number; message: string } | null {
  if (typeof err !== "object" || err === null || !("type" in err)) return null;
  const type = (err as { type?: unknown }).type;
  if (type === "entity.parse.failed") return { status: 400, message: "The request body is not valid JSON." };
  if (type === "entity.too.large") return { status: 413, message: "The request body is too large." };
  if (type === "encoding.unsupported" || type === "charset.unsupported") return { status: 415, message: "Unsupported request encoding." };
  return null;
}

export function notFoundHandler(req: Request, res: Response): void {
  const body: ApiErrorResponse = { error: { message: `Route not found: ${req.method} ${req.path}` } };
  res.status(404).json(body);
}
