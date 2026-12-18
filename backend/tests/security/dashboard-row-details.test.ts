import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import type { DataFreshnessDTO } from "@ai-sales/shared";

/* -------------------------------------------------------------------------
 * Row-level sync validation messages can quote a sheet cell's value. On the
 * dashboard (overview and comparable growth) SALES_USER gets only the counts;
 * ADMIN/MANAGER get the messages. Services are mocked — no database, no FMS.
 * ---------------------------------------------------------------------- */

const CELL_PROBLEM = 'Bill No. 4021: Invalid "Bill Amount": "₹12,50O.00 (approved by R. Fictional)" (must be a non-negative number)';
const NOTICE = 'Bill No. 4022: Customer Name is blank in the FMS sheet — counted as "Unknown customer (Bill No. 4022)" until it\'s filled in';

const freshness = (): DataFreshnessDTO => ({
  saleDateBasis: "basis",
  latestSaleDate: "2026-12-16",
  lastFmsSyncAt: "2026-12-17T09:00:00.000Z",
  syncError: null,
  rowsNotSynced: 1,
  rowProblems: [CELL_PROBLEM],
  rowNotices: [NOTICE],
  lastImport: null,
});

const findUniqueUser = vi.fn();
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUniqueUser(...a) } },
}));
vi.mock("../../src/modules/dashboard/dashboard.service.js", () => ({
  getDashboardOverview: vi.fn(async () => ({ totals: { sales: "1" }, dataFreshness: freshness() })),
}));
vi.mock("../../src/modules/dashboard/sales-comparison.service.js", () => ({
  getComparablePeriodAnalysis: vi.fn(async () => ({ periods: [], warnings: [], dataFreshness: freshness() })),
}));
vi.mock("../../src/modules/fms/fms-client.factory.js", () => ({
  isFmsConfigured: () => false,
  getFmsClient: () => null,
  getCachedFmsClient: () => null,
}));

const { createApp } = await import("../../src/app.js");
const { signSessionToken } = await import("../../src/lib/jwt.js");
const { SESSION_COOKIE_NAME } = await import("../../src/config/constants.js");
const { dataFreshnessForRole } = await import("../../src/modules/dashboard/month-to-date.js");

const app = createApp();
type Role = "ADMIN" | "MANAGER" | "SALES_USER";
const as = (role: Role) => {
  findUniqueUser.mockResolvedValue({ id: "u1", role, companyId: "c1", isActive: true });
  return `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: "u1", role, companyId: "c1" })}`;
};

beforeEach(() => findUniqueUser.mockReset());

describe.each(["/api/dashboard/overview", "/api/dashboard/sales-growth/comparable"])("%s — row validation details by role", (path) => {
  it("SALES_USER gets counts only: no cell values, bill numbers or validation text", async () => {
    const res = await request(app).get(path).set("Cookie", as("SALES_USER"));
    expect(res.status).toBe(200);
    const f = res.body.dataFreshness as DataFreshnessDTO;
    expect(f.rowsNotSynced).toBe(1);
    expect(f.rowNoticeCount).toBe(1);
    expect(f.rowDetailsRestricted).toBe(true);
    expect(f.rowProblems).toEqual([]);
    expect(f.rowNotices).toEqual([]);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/12,50O|R\. Fictional|Bill No\. 402[12]|Invalid "Bill Amount"/);
  });

  it.each<Role>(["MANAGER", "ADMIN"])("%s gets the row messages", async (role) => {
    const res = await request(app).get(path).set("Cookie", as(role));
    expect(res.status).toBe(200);
    expect(res.body.dataFreshness.rowProblems).toEqual([CELL_PROBLEM]);
    expect(res.body.dataFreshness.rowNotices).toEqual([NOTICE]);
    expect(res.body.dataFreshness.rowDetailsRestricted).toBeUndefined();
  });
});

describe("dataFreshnessForRole", () => {
  it("fails closed: any role other than ADMIN/MANAGER is restricted", () => {
    for (const role of ["SALES_USER", "VIEWER", "", "admin"]) {
      const f = dataFreshnessForRole(freshness(), role);
      expect(f.rowProblems, role).toEqual([]);
      expect(f.rowDetailsRestricted, role).toBe(true);
    }
  });

  it("does not modify the shared (cached) DTO it is given", () => {
    const original = freshness();
    dataFreshnessForRole(original, "SALES_USER");
    expect(original.rowProblems).toEqual([CELL_PROBLEM]);
  });
});
