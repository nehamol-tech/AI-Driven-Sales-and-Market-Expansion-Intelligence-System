/**
 * What users see when the FMS (Google Sheets via Apps Script) cannot be read.
 *
 * Upstream error text — Apps Script error strings, network errors, database
 * exceptions, sheet column lists — can contain URLs, deployment ids, sheet
 * structure or stack fragments. It goes to the server log only (with URLs and
 * credential-looking values redacted). Responses carry these fixed messages.
 */
import { logger } from "./logger.js";

/** Short clause; the dashboard renders it as "FMS sync failed at <time> IST: <this>." */
export const FMS_SYNC_FAILED_PUBLIC = "the FMS sheet could not be read (details are in the server log)";
export const FMS_UNAVAILABLE_PUBLIC = "The FMS data source could not be read right now. Please try again later; an administrator can find the details in the server log.";
export const FMS_LAYOUT_PUBLIC = "The FMS sheet's layout was not recognised. An administrator can find the details in the server log.";
export const FMS_SHEET_UNUSABLE_PUBLIC =
  "The FMS sheet returned no usable rows right now (it may be recalculating or showing formula errors), so no figures are shown. An administrator can find the details in the server log.";
export const FMS_REQUEST_REJECTED_PUBLIC = "The FMS data source rejected this request. An administrator can find the details in the server log.";

const MAX_LOGGED = 2000;

/** Removes URLs, bearer tokens and key=value credentials; caps length. Used for logs and the ADMIN diagnostics endpoint. */
export function redactSecrets(text: string): string {
  return text
    // Any scheme — http(s), but also postgresql://user:password@host connection strings.
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)`]+/gi, "[url removed]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [removed]")
    .replace(/\b(api[_-]?key|key|token|access[_-]?token|secret|password|passwd|signature|sig|auth)\s*[=:]\s*[^\s&"',;]+/gi, "$1=[removed]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key removed]")
    .slice(0, MAX_LOGGED);
}

function describe(detail: unknown): string {
  if (detail instanceof Error) return detail.message;
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

/** Logs the real upstream failure server-side (redacted). Never returns it. */
export function logUpstreamFailure(context: string, detail: unknown, meta: Record<string, unknown> = {}): void {
  logger.warn(context, { ...meta, detail: redactSecrets(describe(detail)) });
}

export type FmsReadFailure =
  | { status: "upstream_error"; message: string }
  | { status: "layout_invalid"; problems: string[] }
  /** The sheet answered but holds no usable rows (blank / formula errors) — unavailable, never "zero". */
  | { status: "sheet_unusable"; message: string };

/** 502 for an FMS read failure: logs the detail, responds with fixed text only (no `details`). */
export function sendFmsReadFailure(res: { status(code: number): { json(body: unknown): unknown } }, failure: FmsReadFailure, context: string): void {
  if (failure.status === "layout_invalid") {
    logUpstreamFailure(`FMS sheet layout not recognised (${context})`, failure.problems);
    res.status(502).json({ error: { message: FMS_LAYOUT_PUBLIC } });
    return;
  }
  if (failure.status === "sheet_unusable") {
    logUpstreamFailure(`FMS sheet returned no usable rows (${context})`, failure.message);
    res.status(502).json({ error: { message: FMS_SHEET_UNUSABLE_PUBLIC } });
    return;
  }
  logUpstreamFailure(`FMS read failed (${context})`, failure.message);
  res.status(502).json({ error: { message: FMS_UNAVAILABLE_PUBLIC } });
}
