import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import type { FetchFmsDataParams, FetchFmsDataResult, FmsClient } from "../../src/modules/fms/fms.client.js";

/* -------------------------------------------------------------------------
 * Raw FMS / Apps Script error text must never reach an ordinary logged-in
 * user. The upstream failure below contains a script URL with a deployment
 * id and a key, a Prisma-style database message and a column list — none of
 * it may appear in any response except the ADMIN-only diagnostics endpoint,
 * and there only with URLs and credentials redacted.
 * Prisma and the FMS client are mocked: no network, no database.
 * ---------------------------------------------------------------------- */

const SECRET_URL = "https://script.google.com/macros/s/AKfyDEPLOYMENTSECRET123/exec?key=sk_live_abc123";
const RAW_FAILURE = `request to ${SECRET_URL} failed, reason: ECONNRESET at TLSSocket (internal/net.js:1:1)`;
const RAW_ROW_PROBLEM = "Bill No. 77: could not be saved (details are in the server log)";

const findUniqueUser = vi.fn();
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => findUniqueUser(...args) } },
}));

const fetchData = vi.fn<(params: FetchFmsDataParams) => Promise<FetchFmsDataResult>>();
vi.mock("../../src/modules/fms/fms-client.factory.js", () => ({
  isFmsConfigured: () => true,
  getFmsClient: (): FmsClient => ({ fetchData }),
  getCachedFmsClient: (): FmsClient => ({ fetchData }),
}));

vi.mock("../../src/modules/fms/fms-auto-sync.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/modules/fms/fms-auto-sync.js")>();
  return {
    ...actual,
    getFmsSyncStatus: () => ({
      lastSuccessAt: new Date("2026-12-17T08:00:00Z"),
      lastFailure: { at: new Date("2026-12-17T08:05:00Z"), message: RAW_FAILURE },
      rowsNotSynced: 1,
      rowProblems: [RAW_ROW_PROBLEM],
      rowNotices: [],
      lastDataChange: null,
      lastRun: null,
    }),
  };
});

const warn = vi.fn();
vi.mock("../../src/lib/logger.js", () => ({
  logger: { warn: (...a: unknown[]) => warn(...a), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { createApp } = await import("../../src/app.js");
const { signSessionToken } = await import("../../src/lib/jwt.js");
const { SESSION_COOKIE_NAME } = await import("../../src/config/constants.js");
const { redactSecrets, sendFmsReadFailure, FMS_SYNC_FAILED_PUBLIC } = await import("../../src/lib/public-errors.js");
const { toDataFreshness } = await import("../../src/modules/dashboard/month-to-date.js");

const app = createApp();
type Role = "ADMIN" | "MANAGER" | "SALES_USER";
const as = (role: Role) => {
  findUniqueUser.mockResolvedValue({ id: "u1", role, companyId: "c1", isActive: true });
  return `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: "u1", role, companyId: "c1" })}`;
};

/** Anything that would reveal infrastructure or the raw upstream text. */
const LEAKS = [/script\.google\.com/i, /AKfy/, /sk_live/, /key=/i, /ECONNRESET/, /TLSSocket/, /internal\/net/, /No header row/, /Sheet not allowed/, /allowedSheets/];
const expectNoLeak = (body: unknown) => {
  const text = JSON.stringify(body);
  for (const re of LEAKS) expect(text, `response leaked ${re}`).not.toMatch(re);
};

beforeEach(() => {
  fetchData.mockReset();
  findUniqueUser.mockReset();
  warn.mockReset();
});

describe("GET /api/dashboard/sync-status — safe for every role", () => {
  it.each<Role>(["SALES_USER", "MANAGER", "ADMIN"])("%s sees the failure time and a fixed message, never the raw error", async (role) => {
    const res = await request(app).get("/api/dashboard/sync-status").set("Cookie", as(role));
    expect(res.status).toBe(200);
    expect(res.body.syncError).toEqual({ at: "2026-12-17T08:05:00.000Z", message: FMS_SYNC_FAILED_PUBLIC });
    expect(res.body.lastSuccessAt).toBe("2026-12-17T08:00:00.000Z");
    expectNoLeak(res.body);
  });
});

describe("GET /api/fms/sync-diagnostics — ADMIN only, redacted", () => {
  it.each<Role>(["SALES_USER", "MANAGER"])("%s gets 403 and no diagnostic text", async (role) => {
    const res = await request(app).get("/api/fms/sync-diagnostics").set("Cookie", as(role));
    expect(res.status).toBe(403);
    expectNoLeak(res.body);
  });

  it("is 401 without a session", async () => {
    expect((await request(app).get("/api/fms/sync-diagnostics")).status).toBe(401);
  });

  it("ADMIN gets the detail with the URL and key removed", async () => {
    const res = await request(app).get("/api/fms/sync-diagnostics").set("Cookie", as("ADMIN"));
    expect(res.status).toBe(200);
    expect(res.body.lastFailure.message).toContain("[url removed]");
    expect(res.body.lastFailure.message).toContain("ECONNRESET"); // the useful part survives
    expect(JSON.stringify(res.body)).not.toMatch(/script\.google\.com|AKfy|sk_live/);
    expect(res.body.rowProblems).toEqual([RAW_ROW_PROBLEM]);
  });
});

describe("FMS read endpoints — 502/400 carry fixed text only, detail is logged", () => {
  it("GET /api/fms/data: network failure", async () => {
    fetchData.mockResolvedValue({ status: "network_error", message: RAW_FAILURE });
    const res = await request(app).get("/api/fms/data?sheet=Data&limit=5").set("Cookie", as("MANAGER"));
    expect(res.status).toBe(502);
    expect(res.body.error.details).toBeUndefined();
    expectNoLeak(res.body);
    // Logged server-side, redacted.
    expect(warn).toHaveBeenCalled();
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("ECONNRESET");
    expect(logged).not.toMatch(/AKfy|sk_live/);
  });

  it("GET /api/fms/data: Apps Script rejects the request", async () => {
    fetchData.mockResolvedValue({ status: "upstream_rejected", error: "Sheet not allowed: Secret_Tab", allowedSheets: ["Data", "Hidden_Payroll"] });
    const res = await request(app).get("/api/fms/data?sheet=Data&limit=5").set("Cookie", as("MANAGER"));
    expect(res.status).toBe(400);
    expectNoLeak(res.body);
    expect(JSON.stringify(res.body)).not.toMatch(/Secret_Tab|Hidden_Payroll/);
  });

  it("GET /api/fms/fulfilment: network failure", async () => {
    fetchData.mockResolvedValue({ status: "network_error", message: RAW_FAILURE });
    const res = await request(app).get("/api/fms/fulfilment").set("Cookie", as("MANAGER"));
    expect(res.status).toBe(502);
    expectNoLeak(res.body);
  });

  it("sendFmsReadFailure (used by the overdue and fulfilment routes) never returns layout problems", () => {
    const sent: unknown[] = [];
    const res = { status: () => ({ json: (b: unknown) => sent.push(b) }) };
    sendFmsReadFailure(res, { status: "layout_invalid", problems: ["No header row with Bill No. in Account_Process"] }, "test");
    sendFmsReadFailure(res, { status: "upstream_error", message: RAW_FAILURE }, "test");
    for (const b of sent) expectNoLeak(b);
  });
});

describe("dashboard data freshness (overview, comparable growth)", () => {
  it("carries a fixed sync-failure message", () => {
    const dto = toDataFreshness(null, {
      lastSuccessAt: null,
      lastFailure: { at: new Date("2026-12-17T08:05:00Z"), message: RAW_FAILURE },
      rowsNotSynced: 0,
      rowProblems: [],
    });
    expect(dto.syncError?.message).toBe(FMS_SYNC_FAILED_PUBLIC);
    expectNoLeak(dto);
  });
});

describe("redactSecrets", () => {
  it("removes URLs, bearer tokens, key/token/password values and private keys; keeps the rest", () => {
    const out = redactSecrets(
      `GET ${SECRET_URL} -> 500; Authorization: Bearer ya29.a0AfH6SMB; token=abc123&password: hunter2 -----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY----- timeout`,
    );
    expect(out).not.toMatch(/script\.google|AKfy|sk_live|ya29|abc123|hunter2|MIIE/);
    expect(out).toContain("500");
    expect(out).toContain("timeout");
  });

  it("caps very long text", () => {
    expect(redactSecrets("x".repeat(10_000)).length).toBeLessThanOrEqual(2000);
  });
});
