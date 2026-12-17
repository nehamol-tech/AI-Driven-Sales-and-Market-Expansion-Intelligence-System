import { describe, it, expect } from "vitest";
import { getDashboardOverview, type DashboardPrismaDeps } from "../../src/modules/dashboard/dashboard.service.js";

function makeEmptyPrisma(): DashboardPrismaDeps {
  return {
    salesRecord: {
      aggregate: async () => ({ _sum: { orderValue: null }, _count: { _all: 0 } }),
      count: async () => 0,
      findMany: async () => [],
      groupBy: async () => [],
    },
    companyTargetState: {
      count: async () => 0,
    },
    product: {
      findUnique: async () => null,
    },
  };
}

describe("getDashboardOverview with zero sales records", () => {
  it("returns insufficient_data for every sales-derived metric instead of zero", async () => {
    const dashboard = await getDashboardOverview(makeEmptyPrisma(), "company_1");

    expect(dashboard.totalSales).toEqual({ status: "insufficient_data" });
    expect(dashboard.totalOrders).toEqual({ status: "insufficient_data" });
    expect(dashboard.totalCustomers).toEqual({ status: "insufficient_data" });
    expect(dashboard.newCustomers).toEqual({ status: "insufficient_data" });
    expect(dashboard.topProduct).toEqual({ status: "insufficient_data" });
    expect(dashboard.averageOrderValue).toEqual({ status: "insufficient_data" });
  });

  it("reports targetExpansionStateCount as a real zero, not insufficient_data — a COUNT() is always fully known", async () => {
    const dashboard = await getDashboardOverview(makeEmptyPrisma(), "company_1");
    expect(dashboard.targetExpansionStateCount).toEqual({ status: "ok", value: 0 });
  });

  it("always returns insufficient_data for conversionRate in Phase 1, regardless of sales data", async () => {
    const dashboard = await getDashboardOverview(makeEmptyPrisma(), "company_1");
    expect(dashboard.conversionRate).toEqual({ status: "insufficient_data" });
  });
});

describe("getDashboardOverview with real sales data", () => {
  function makePopulatedPrisma(): DashboardPrismaDeps {
    return {
      salesRecord: {
        aggregate: async () => ({ _sum: { orderValue: 10000 }, _count: { _all: 4 } }),
        count: async () => 2,
        findMany: async () => [{ customerName: "Acme" }, { customerName: "Beta" }, { customerName: "Gamma" }],
        groupBy: async () => [{ productId: "prod_1", _sum: { orderValue: 6000 } }],
      },
      companyTargetState: {
        count: async () => 3,
      },
      product: {
        findUnique: async () => ({ id: "prod_1", name: "Widget Pro" }),
      },
    };
  }

  it("computes real values from the underlying data instead of insufficient_data", async () => {
    const dashboard = await getDashboardOverview(makePopulatedPrisma(), "company_1");

    expect(dashboard.totalSales).toEqual({ status: "ok", value: "10000" });
    expect(dashboard.totalOrders).toEqual({ status: "ok", value: 4 });
    expect(dashboard.totalCustomers).toEqual({ status: "ok", value: 3 });
    expect(dashboard.newCustomers).toEqual({ status: "ok", value: 2 });
    expect(dashboard.targetExpansionStateCount).toEqual({ status: "ok", value: 3 });
    expect(dashboard.averageOrderValue).toEqual({ status: "ok", value: "2500.00" });
    expect(dashboard.topProduct).toEqual({
      status: "ok",
      value: { productId: "prod_1", name: "Widget Pro", totalOrderValue: "6000" },
    });
    // Still no fabricated conversion rate even with real sales data.
    expect(dashboard.conversionRate).toEqual({ status: "insufficient_data" });
  });
});

describe("getDashboardOverview excludes cancelled sales", () => {
  it("filters every SalesRecord query to cancelledAt: null", async () => {
    const wheres: unknown[] = [];
    const record = (result: unknown) => async (args: { where: unknown }) => {
      wheres.push(args.where);
      return result;
    };
    const prisma: DashboardPrismaDeps = {
      salesRecord: {
        aggregate: record({ _sum: { orderValue: null }, _count: { _all: 0 } }),
        count: record(0),
        findMany: record([]),
        groupBy: record([]),
      },
      companyTargetState: { count: async () => 0 },
      product: { findUnique: async () => null },
    };

    await getDashboardOverview(prisma, "company_1");

    // Latest sale up to today, totals, customers, new customers, top product, the two compared periods and today.
    expect(wheres).toHaveLength(8);
    for (const where of wheres) expect(where).toMatchObject({ companyId: "company_1", cancelledAt: null });
  });
});

describe("getDashboardOverview same-date sales growth and data freshness", () => {
  function prismaFor(latestSale: Date | null, byStart: Record<string, { _sum: { orderValue: string }; _count: { _all: number } }>, dateFilters: unknown[] = []): DashboardPrismaDeps {
    return {
      salesRecord: {
        aggregate: async (args: any) => {
          const date = args.where.date;
          if (date) dateFilters.push(date);
          if (date && !date.gte) return { _max: { date: latestSale } }; // latest sale up to today
          if (!date) return { _sum: { orderValue: "100000" }, _count: { _all: 200 }, _max: { date: latestSale } };
          return byStart[`${date.gte.toISOString()}..${date.lt.toISOString()}`] ?? { _sum: { orderValue: null }, _count: { _all: 0 } };
        },
        count: async () => 0,
        findMany: async () => [],
        groupBy: async () => [],
      },
      companyTargetState: { count: async () => 0 },
      product: { findUnique: async () => null },
    } as any;
  }

  it("runs from the 1st to the latest sale (4 Dec) against the same dates last month, and reports freshness", async () => {
    const dateFilters: unknown[] = [];
    const prisma = prismaFor(
      new Date("2026-12-03T18:30:00Z"), // 4 Dec IST
      {
        "2026-11-30T18:30:00.000Z..2026-12-04T18:30:00.000Z": { _sum: { orderValue: "3320715" }, _count: { _all: 79 } },
        "2026-10-31T18:30:00.000Z..2026-11-04T18:30:00.000Z": { _sum: { orderValue: "2724745" }, _count: { _all: 58 } },
      },
      dateFilters,
    );
    const dashboard = await getDashboardOverview(prisma, "company_1", {
      now: new Date("2026-12-05T04:30:00Z"),
      syncStatus: { lastSuccessAt: new Date("2026-12-05T04:25:00Z"), lastFailure: null, rowsNotSynced: 1, rowProblems: ["Bill No. 3952: Missing required field: \"Customer Name\""] },
    });

    expect(dateFilters[0]).toEqual({ lt: new Date("2026-12-05T18:30:00Z") }); // never past today
    expect(dashboard.monthToDate).toEqual({
      status: "ok",
      value: {
        current: { from: "2026-12-01", to: "2026-12-04", sales: "3320715", orders: 79, averageOrderValue: "42034" },
        previous: { from: "2026-11-01", to: "2026-11-04", sales: "2724745", orders: 58, averageOrderValue: "46978" },
        difference: "595970",
        growthPct: 21.87,
        dayCount: 4,
        previousDayCount: 4,
        includesToday: false,
        today: { date: "2026-12-05", sales: "0", orders: 0 },
      },
    });
    expect(dashboard.dataFreshness).toMatchObject({ latestSaleDate: "2026-12-04", lastFmsSyncAt: "2026-12-05T04:25:00.000Z", syncError: null, rowsNotSynced: 1 });
    expect(dashboard.dataFreshness.saleDateBasis).toContain("Dispatched Date");
  });

  it("moves forward to 1–5 Dec vs 1–5 Nov once a 5 Dec sale has synced", async () => {
    const prisma = prismaFor(new Date("2026-12-04T18:30:00Z"), {
      "2026-11-30T18:30:00.000Z..2026-12-05T18:30:00.000Z": { _sum: { orderValue: "3340715" }, _count: { _all: 80 } },
      "2026-10-31T18:30:00.000Z..2026-11-05T18:30:00.000Z": { _sum: { orderValue: "3000000" }, _count: { _all: 70 } },
      "2026-12-04T18:30:00.000Z..2026-12-05T18:30:00.000Z": { _sum: { orderValue: "20000" }, _count: { _all: 1 } },
    });
    const dashboard = await getDashboardOverview(prisma, "company_1", { now: new Date("2026-12-05T08:30:00Z") });
    expect(dashboard.monthToDate).toMatchObject({
      status: "ok",
      value: { current: { from: "2026-12-01", to: "2026-12-05", sales: "3340715" }, previous: { from: "2026-11-01", to: "2026-11-05", sales: "3000000" }, includesToday: true, growthPct: 11.36 },
    });
  });

  it("on 1 Jan compares 1 Jan with 1 Dec", async () => {
    const prisma = prismaFor(new Date("2026-12-30T18:30:00Z"), {
      "2026-11-30T18:30:00.000Z..2026-12-01T18:30:00.000Z": { _sum: { orderValue: "500000" }, _count: { _all: 10 } },
    });
    const dashboard = await getDashboardOverview(prisma, "company_1", { now: new Date("2027-01-01T06:00:00Z") });
    expect(dashboard.monthToDate).toMatchObject({
      status: "ok",
      value: { current: { from: "2027-01-01", to: "2027-01-01", sales: "0" }, previous: { from: "2026-12-01", to: "2026-12-01", sales: "500000" }, growthPct: -100 },
    });
  });

  it("has no comparison and no freshness dates without sales or a sync", async () => {
    const dashboard = await getDashboardOverview(makeEmptyPrisma(), "company_1");
    expect(dashboard.monthToDate).toEqual({ status: "insufficient_data" });
    expect(dashboard.dataFreshness).toEqual({ saleDateBasis: expect.any(String), latestSaleDate: null, lastFmsSyncAt: null, syncError: null, rowsNotSynced: 0, rowProblems: [], rowNotices: [], lastImport: null });
  });
});

describe("getDashboardOverview customer count", () => {
  it("counts each customer account once, whatever capitals or spacing its bills use, and never the missing-name placeholder", async () => {
    const prisma = makeEmptyPrisma();
    prisma.salesRecord.aggregate = async () => ({ _sum: { orderValue: "500" }, _count: { _all: 4 }, _max: { date: null } }) as any;
    prisma.salesRecord.findMany = async () => [
      { accountId: "acc_demo", customerName: "Demo Tools & Fasteners" },
      { accountId: "acc_demo", customerName: "Demo tools & fasteners" },
      { accountId: "acc_test", customerName: "Test Hardware" },
      { accountId: null, customerName: "Customer name missing (Bill No. 3952)" },
    ];
    const dashboard = await getDashboardOverview(prisma, "company_1");
    expect(dashboard.totalCustomers).toEqual({ status: "ok", value: 2 });
  });
});
