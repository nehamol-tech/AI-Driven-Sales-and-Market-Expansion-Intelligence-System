import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import type { FetchFmsDataParams, FetchFmsDataResult, FmsClient } from "../../src/modules/fms/fms.client.js";

/* -------------------------------------------------------------------------
 * Receivables (Account_Process sheet) and order fulfilment are ADMIN/MANAGER
 * only. For every restricted endpoint and all three roles:
 *  - SALES_USER gets 403 and the FMS client is never called (no sheet read);
 *  - ADMIN and MANAGER pass the role check and the sheet IS read.
 * The FMS client returns a network error so the allowed calls end in a 502
 * without needing sheet fixtures — what matters here is who reaches the read.
 * Prisma and the FMS client are mocked: no network, no database.
 * ---------------------------------------------------------------------- */

const findUniqueUser = vi.fn();
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => findUniqueUser(...args) },
    account: { findMany: async () => [] },
    salesRecord: { findMany: async () => [], aggregate: async () => ({ _sum: { orderValue: null }, _count: 0, _max: { date: null } }) },
    leadScore: { findMany: async () => [] },
    product: { findMany: async () => [] },
    auditLog: { create: async () => ({}) },
  },
}));

const fetchData = vi.fn<(p: FetchFmsDataParams) => Promise<FetchFmsDataResult>>();
vi.mock("../../src/modules/fms/fms-client.factory.js", () => ({
  isFmsConfigured: () => true,
  getFmsClient: (): FmsClient => ({ fetchData }),
  getCachedFmsClient: (): FmsClient => ({ fetchData }),
  FMS_WARM_REQUESTS: [],
}));

const { createApp } = await import("../../src/app.js");
const { signSessionToken } = await import("../../src/lib/jwt.js");
const { SESSION_COOKIE_NAME } = await import("../../src/config/constants.js");
const { clearOpportunitiesCache } = await import("../../src/modules/opportunities/opportunities.service.js");

const app = createApp();
type Role = "ADMIN" | "MANAGER" | "SALES_USER";
const as = (role: Role) => {
  findUniqueUser.mockResolvedValue({ id: "u1", role, companyId: "c1", isActive: true });
  return `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: "u1", role, companyId: "c1" })}`;
};

const RESTRICTED = [
  "/api/fms/fulfilment",
  "/api/fms/fulfilment?page=1&pageSize=25",
  "/api/sales-agent/opportunities/overdue",
  "/api/sales-agent/opportunities/overdue?page=1&pageSize=1",
  "/api/sales-agent/opportunities/overdue/acc_1/bills",
  "/api/sales-agent/opportunities/overdue/bills/101",
  "/api/dashboard/kpi-explanations/overdue-bills",
  "/api/fms/data?sheet=Account_Process&limit=5",
];

beforeEach(() => {
  clearOpportunitiesCache();
  findUniqueUser.mockReset();
  fetchData.mockReset();
  fetchData.mockResolvedValue({ status: "network_error", message: "unreachable (test)" });
});

describe.each(RESTRICTED)("GET %s", (path) => {
  it("SALES_USER: 403 before any sheet read", async () => {
    const res = await request(app).get(path).set("Cookie", as("SALES_USER"));
    expect(res.status).toBe(403);
    expect(fetchData).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toMatch(/Balance|Bill Amount|Customer Name|steps/);
  });

  it("SALES_USER: 403 even with invalid parameters (the role check runs before validation)", async () => {
    const bad = path.includes("?") ? `${path}&pageSize=99999` : `${path}?pageSize=99999`;
    const res = await request(app).get(bad).set("Cookie", as("SALES_USER"));
    expect(res.status).toBe(403);
    expect(fetchData).not.toHaveBeenCalled();
  });

  it.each<Role>(["MANAGER", "ADMIN"])("%s: passes the role check and the sheet is read", async (role) => {
    const res = await request(app).get(path).set("Cookie", as(role));
    expect(res.status).not.toBe(403);
    expect(res.status).not.toBe(401);
    expect(fetchData).toHaveBeenCalled();
  });

  it("no session: 401 and no sheet read", async () => {
    expect((await request(app).get(path)).status).toBe(401);
    expect(fetchData).not.toHaveBeenCalled();
  });
});

describe("unrelated permissions are unchanged", () => {
  it("SALES_USER can still open the other KPI explanations (not receivables)", async () => {
    const res = await request(app).get("/api/dashboard/kpi-explanations/products").set("Cookie", as("SALES_USER"));
    expect(res.status).not.toBe(403);
  });

  it("SALES_USER can still open the Opportunity Center list (not receivables)", async () => {
    const res = await request(app).get("/api/sales-agent/opportunities").set("Cookie", as("SALES_USER"));
    expect(res.status).not.toBe(403);
  });
});
