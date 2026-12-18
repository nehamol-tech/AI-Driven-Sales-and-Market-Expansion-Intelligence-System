import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";

/* -------------------------------------------------------------------------
 * The global error handler must never send stack traces, SQL/Prisma errors,
 * filesystem paths, credentials or internal exception text to a client —
 * in development as well as production. The detail goes to the server log
 * (redacted) under a request id that the client also receives.
 * ---------------------------------------------------------------------- */

const logError = vi.fn();
vi.mock("../../src/lib/logger.js", () => ({
  logger: { error: (...a: unknown[]) => logError(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const INTERNAL = Object.assign(
  new Error(
    'Invalid `prisma.salesRecord.findMany()` invocation: Raw query failed. Code: `42P01`. Message: `relation "SalesRecord" does not exist` SELECT * FROM "SalesRecord" WHERE password=hunter2; connecting to postgresql://admin:S3cretPass@db.internal:5432/prod',
  ),
  { stack: "Error: boom\n    at handler (E:\\projects\\AI sales agent\\backend\\src\\modules\\sales\\sales.service.ts:42:7)\n    at /home/app/node_modules/express/lib/router/layer.js:95:5" },
);
const LEAKS = [/prisma/i, /42P01/, /SELECT/, /SalesRecord/, /hunter2/, /S3cretPass/, /postgresql:/, /db\.internal/, /node_modules/, /sales\.service\.ts/, /E:\\\\projects/, /\/home\/app/, /\bat handler\b/, /stack/i];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function appFor(nodeEnv: "development" | "production" | "test") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  const { errorHandler } = await import("../../src/middleware/error-handler.middleware.js");
  const { AppError, BadRequestError, NotFoundError } = await import("../../src/lib/errors.js");
  const app = express();
  app.use(express.json({ limit: "1kb" }));
  app.get("/internal", () => {
    throw INTERNAL;
  });
  app.get("/string", () => {
    throw "raw string with password=hunter2";
  });
  app.get("/app-500", () => {
    throw new AppError("Database pool exhausted at db.internal:5432", 503);
  });
  app.get("/bad", () => {
    throw new BadRequestError("Date range is invalid", { field: "from" });
  });
  app.get("/missing", () => {
    throw new NotFoundError("Customer not found");
  });
  app.post("/json", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return app;
}

beforeEach(() => logError.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe.each(["development", "production", "test"] as const)("errorHandler with NODE_ENV=%s", (nodeEnv) => {
  it("an unexpected exception returns only a fixed message and a request id", async () => {
    const res = await request(await appFor(nodeEnv)).get("/internal");
    expect(res.status).toBe(500);
    expect(Object.keys(res.body.error).sort()).toEqual(["message", "requestId"]);
    expect(res.body.error.message).toBe("Internal server error");
    expect(res.body.error.requestId).toMatch(UUID);
    expect(res.headers["x-request-id"]).toBe(res.body.error.requestId);
    const text = JSON.stringify(res.body);
    for (const re of LEAKS) expect(text, `leaked ${re}`).not.toMatch(re);
  });

  it("logs the detail server-side under the same request id, with credentials redacted", async () => {
    const res = await request(await appFor(nodeEnv)).get("/internal");
    expect(logError).toHaveBeenCalledTimes(1);
    const [, meta] = logError.mock.calls[0] as [string, Record<string, unknown>];
    expect(meta.requestId).toBe(res.body.error.requestId);
    expect(String(meta.message)).toContain("42P01"); // diagnosis kept
    expect(String(meta.stack)).toContain("sales.service.ts"); // stack kept in the log
    expect(JSON.stringify(meta)).not.toMatch(/S3cretPass|hunter2|postgresql:\/\/admin/);
  });

  it("a thrown non-Error value is handled the same way", async () => {
    const res = await request(await appFor(nodeEnv)).get("/string");
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("hunter2");
  });

  it("a 5xx AppError's message is internal too", async () => {
    const res = await request(await appFor(nodeEnv)).get("/app-500");
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe("Internal server error");
    expect(JSON.stringify(res.body)).not.toMatch(/db\.internal|pool/);
  });

  it("intentional 4xx AppErrors keep their user-facing message and details", async () => {
    const app = await appFor(nodeEnv);
    const bad = await request(app).get("/bad");
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { message: "Date range is invalid", details: { field: "from" } } });
    const missing = await request(app).get("/missing");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: { message: "Customer not found" } });
  });

  it("malformed and oversized JSON bodies get fixed messages, never the parser's text or the body", async () => {
    const app = await appFor(nodeEnv);
    const bad = await request(app).post("/json").set("Content-Type", "application/json").send('{"password":"hunter2",');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { message: "The request body is not valid JSON." } });
    const big = await request(app).post("/json").set("Content-Type", "application/json").send(JSON.stringify({ x: "y".repeat(5000) }));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ error: { message: "The request body is too large." } });
  });
});
