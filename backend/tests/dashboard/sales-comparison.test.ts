import { describe, expect, it } from "vitest";
import type { ExplainOrder, KpiExplanationPrismaDeps } from "../../src/modules/dashboard/kpi-explanation.service.js";
import { parseProductLines } from "../../src/modules/dashboard/product-lines.js";
import { buildComparablePeriodAnalysis, getComparablePeriodAnalysis } from "../../src/modules/dashboard/sales-comparison.service.js";

// 5 Dec 2026, 10:00 India time. With the latest sale on 4 Dec: 1–4 Dec vs 1–4 Nov.
const NOW = new Date("2026-12-05T04:30:00Z");

/** An order on an India calendar day, stored as India midnight like FMS-synced orders. */
function o(day: string, value: number, customer: string, productAndQty: string | null = "R (2.50) - 1 Box", billNo: string | null = null): ExplainOrder {
  return {
    date: new Date(Date.parse(`${day}T00:00:00+05:30`)),
    orderValue: value,
    customerName: customer,
    accountId: `acc_${customer}`,
    accountName: customer,
    productId: null,
    productName: null,
    distributorId: null,
    billNo,
    productAndQty,
    externalRef: billNo ? `${billNo}|${day} 10:00:00` : null,
  };
}

describe("parseProductLines", () => {
  it("reads one product per line as '<product> - <quantity> <unit>'", () => {
    const { lines, unreadable } = parseProductLines("R (2.50) - 6 Box\nSS 308 (2.50) - 50 Pkt S\nC (0.80) - 3\nFlux - El8 (Ind) - 10 Bag\n");
    expect(unreadable).toEqual([]);
    expect(lines.map((l) => [l.product, l.quantity, l.unit])).toEqual([
      ["R (2.50)", 6, "Box"],
      ["SS 308 (2.50)", 50, "Pkt S"],
      ["C (0.80)", 3, null], // no unit written — never guessed
      ["Flux - El8 (Ind)", 10, "Bag"], // the name itself contains " - "
    ]);
  });

  it("groups names that differ only in spacing or case, and reports lines it can't read", () => {
    const { lines, unreadable } = parseProductLines("Rasi Metal Cut (3.15)  - 5 Pkt \nrasi metal cut (3.15) - 2 Pkt\nsee attached list");
    expect(lines[0].key).toBe(lines[1].key);
    expect(unreadable).toEqual(["see attached list"]);
    expect(parseProductLines(null)).toEqual({ lines: [], unreadable: [] });
  });
});

describe("buildComparablePeriodAnalysis", () => {
  const orders = [
    o("2026-09-10", 999, "Old"), // history only: makes "Old" a repeat customer
    o("2026-12-01", 1000, "Old", "R (2.50) - 2 Box\nC (0.80) - 10", "301"),
    o("2026-12-04", 600, "Newbie", "R (2.50) - 1 Box", "302"),
    o("2026-12-04", 400, "Old", "C (0.80) - 5", "303"),
    o("2026-11-02", 500, "Old", "R (2.50) - 3 Box", "201"),
    o("2026-11-04", 300, "Gone", "R (3.15) - 1 Box", "202"),
    o("2026-11-04", 200, "Gone", null, "202"), // same bill number on a second FMS row
    o("2026-10-31", 5000, "Z"), // outside both windows
  ];
  const a = buildComparablePeriodAnalysis(orders, NOW, { syncStatus: { lastSuccessAt: new Date("2026-12-05T04:25:00Z"), lastFailure: { at: new Date("2026-12-05T04:30:00Z"), message: "HTTP 500" }, rowsNotSynced: 0, rowProblems: [] }, sheetWarnings: ["sheet warning"] });

  it("compares the 1st to the latest sale date with the same dates last month", () => {
    expect(a.current).toEqual({ from: "2026-12-01", to: "2026-12-04", days: 4, sales: "2000", orders: 3, averageOrderValue: "667", averageDailySales: "500", customers: 2 });
    expect(a.previous).toEqual({ from: "2026-11-01", to: "2026-11-04", days: 4, sales: "1000", orders: 3, averageOrderValue: "333", averageDailySales: "250", customers: 2 });
    expect(a.difference).toBe("1000");
    expect(a.growthPct).toBe(100);
  });

  it("reports that today has no sales yet and isn't in the period", () => {
    expect(a.today).toEqual({ date: "2026-12-05", sales: "0", orders: 0 });
    expect(a.includesToday).toBe(false);
  });

  it("moves to 1–5 Dec vs 1–5 Nov once a 5 Dec sale has synced, and flags today as in progress", () => {
    const t = buildComparablePeriodAnalysis([...orders, o("2026-12-05", 7777, "Today")], NOW);
    expect(t.current).toMatchObject({ from: "2026-12-01", to: "2026-12-05", days: 5, sales: "9777", orders: 4 });
    expect(t.previous).toMatchObject({ from: "2026-11-01", to: "2026-11-05", days: 5, sales: "1000" });
    expect(t.includesToday).toBe(true);
    expect(t.today).toEqual({ date: "2026-12-05", sales: "7777", orders: 1 });
    expect(t.warnings.some((w) => w.includes("still in progress"))).toBe(true);
  });

  it("gives a day-by-day comparison and the highest and lowest days, counting empty days as ₹0", () => {
    expect(a.days.map((d) => [d.day, d.currentDate, d.currentSales, d.currentOrders, d.previousDate, d.previousSales, d.previousOrders])).toEqual([
      [1, "2026-12-01", "1000", 1, "2026-11-01", "0", 0],
      [2, "2026-12-02", "0", 0, "2026-11-02", "500", 1],
      [3, "2026-12-03", "0", 0, "2026-11-03", "0", 0],
      [4, "2026-12-04", "1000", 2, "2026-11-04", "500", 2],
    ]);
    expect(a.highestDay.current).toEqual({ date: "2026-12-01", sales: "1000", orders: 1 });
    expect(a.lowestDay.current).toEqual({ date: "2026-12-02", sales: "0", orders: 0 });
    expect(a.highestDay.previous).toEqual({ date: "2026-11-02", sales: "500", orders: 1 });
    expect(a.lowestDay.previous).toEqual({ date: "2026-11-01", sales: "0", orders: 0 });
  });

  it("splits new and repeat customers by their first-ever order", () => {
    expect(a.newVsRepeat.current).toEqual({ new: { customers: 1, orders: 1, sales: "600" }, repeat: { customers: 1, orders: 2, sales: "1400" } });
    // "Gone" first ordered on 4 Nov, so they were new in the previous period.
    expect(a.newVsRepeat.previous).toEqual({ new: { customers: 1, orders: 2, sales: "500" }, repeat: { customers: 1, orders: 1, sales: "500" } });
  });

  it("ranks customers by this period's sales, with their share", () => {
    expect(a.customers.total).toBe(3);
    expect(a.customers.rows.map((c) => [c.name, c.currentSales, c.previousSales, c.change, c.shareOfCurrentPct, c.isNew])).toEqual([
      ["Old", "1400", "500", "900", 70, false],
      ["Newbie", "600", "0", "600", 30, true],
      ["Gone", "0", "500", "-500", 0, false],
    ]);
  });

  it("breaks down products by bills and quantity, never by an invented rupee split", () => {
    const byName = Object.fromEntries(a.products.rows.map((p) => [p.product, p]));
    expect(byName["R (2.50)"]).toMatchObject({
      currentBills: 2,
      previousBills: 1,
      currentQuantity: [{ unit: "Box", quantity: 3 }],
      currentBillValue: "1600", // bills 301 (two products) and 302
      currentSingleProductSales: "600", // only bill 302 is R (2.50) alone
      shareOfCurrentBillsPct: 66.67,
    });
    expect(byName["C (0.80)"]).toMatchObject({ currentBills: 2, currentQuantity: [{ unit: null, quantity: 15 }], currentSingleProductSales: "400" });
    expect(a.products.rows[0].product).toBe("R (2.50)");
    expect(a.products.billsWithoutProducts).toBe(1);
  });

  it("flags a bill number used on more than one row instead of merging or dropping it", () => {
    expect(a.repeatedBillNumbers).toEqual([{ billNo: "202", orders: 2, customers: ["Gone"] }]);
    expect(a.previous.orders).toBe(3); // both rows still counted
    expect(a.warnings.some((w) => w.startsWith("Bill No. 202 appears on 2 separate FMS rows"))).toBe(true);
    expect(a.warnings).toContain("sheet warning");
  });

  it("reports data freshness", () => {
    expect(a.dataFreshness).toMatchObject({ latestSaleDate: "2026-12-04", lastFmsSyncAt: "2026-12-05T04:25:00.000Z", syncError: { at: "2026-12-05T04:30:00.000Z", message: "the FMS sheet could not be read (details are in the server log)" } });
    expect(JSON.stringify(a.dataFreshness)).not.toContain("HTTP 500");
    expect(a.saleDateBasis).toContain("Dispatched Date");
  });

  it("has no growth percentage when last month had no sales in those days", () => {
    const b = buildComparablePeriodAnalysis([o("2026-12-02", 100, "A")], NOW);
    expect(b.growthPct).toBeNull();
    expect(b.previous.averageOrderValue).toBeNull();
  });

  it("on the 1st compares the 1st with the 1st of last month", () => {
    const c = buildComparablePeriodAnalysis(orders, new Date("2026-12-01T06:00:00Z"));
    expect(c.current).toMatchObject({ from: "2026-12-01", to: "2026-12-01", days: 1, sales: "1000", orders: 1 });
    expect(c.previous).toMatchObject({ from: "2026-11-01", to: "2026-11-01", days: 1, sales: "0" });
    expect(c.days).toHaveLength(1);
  });
});

describe("getComparablePeriodAnalysis", () => {
  it("reads only non-cancelled records and turns an unreadable sheet into a warning", async () => {
    let where: unknown;
    const deps: KpiExplanationPrismaDeps = {
      salesRecord: {
        findMany: async (args: { where: unknown }) => {
          where = args.where;
          return [];
        },
        count: async () => 0,
      },
      distributor: { findMany: async () => [] },
      product: { findMany: async () => [] },
    };
    const dto = await getComparablePeriodAnalysis(deps, { companyId: "c1", now: NOW, loadSheet: async () => ({ status: "error", message: "HTTP 500" }) });
    expect(where).toEqual({ companyId: "c1", cancelledAt: null });
    expect(dto.warnings.some((w) => w.includes("couldn't be read") && w.includes("server log"))).toBe(true);
    expect(JSON.stringify(dto)).not.toContain("HTTP 500"); // upstream text stays in the server log
  });
});

describe("getComparablePeriodAnalysis cache", () => {
  it("serves a repeat request from memory with the current sync status, and recomputes after a sync clears it", async () => {
    const { clearComparablePeriodCache } = await import("../../src/modules/dashboard/sales-comparison.service.js");
    clearComparablePeriodCache();
    let reads = 0;
    const deps: KpiExplanationPrismaDeps = {
      salesRecord: {
        findMany: async () => {
          reads++;
          return [];
        },
        count: async () => 0,
      },
      distributor: { findMany: async () => [] },
      product: { findMany: async () => [] },
    };
    const sync = (at: string) => ({ lastSuccessAt: new Date(at), lastFailure: null, rowsNotSynced: 0, rowProblems: [] });
    await getComparablePeriodAnalysis(deps, { companyId: "c1", now: NOW, syncStatus: sync("2026-12-05T04:20:00Z") });
    const second = await getComparablePeriodAnalysis(deps, { companyId: "c1", now: NOW, syncStatus: sync("2026-12-05T04:25:00Z") });
    expect(reads).toBe(1);
    expect(second.dataFreshness.lastFmsSyncAt).toBe("2026-12-05T04:25:00.000Z");
    clearComparablePeriodCache();
    await getComparablePeriodAnalysis(deps, { companyId: "c1", now: NOW });
    expect(reads).toBe(2);
  });
});
