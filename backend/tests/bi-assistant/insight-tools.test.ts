import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import type { ReadOnlyTx } from "../../src/modules/bi-assistant/read-only.js";
import type { ToolContext } from "../../src/modules/bi-assistant/tools.js";
import {
  customerCounts,
  customerMovers,
  customerOrderFrequency,
  moduleRecords,
  moduleTopic,
  moverDirection,
  salespersonActivity,
} from "../../src/modules/bi-assistant/tools-insights.js";

/*
 * Phase 2 tools, tested against a fake read-only transaction that answers each
 * query by its SQL text. The SQL itself is checked against the real database
 * by scripts/bi-assistant-reconcile.ts (independent queries); these tests pin
 * the logic around it. Every name is fictional.
 */

/** India midnight of a calendar day, as stored (18:30 UTC the day before). */
const ist = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 5.5 * 3_600_000);

interface Fake {
  firstBill?: unknown[];
  range?: { first: Date | null; last: Date | null };
  totals?: { total: string; bills: number; customers: number };
  movers?: unknown[];
  activity?: unknown[];
  days?: unknown[];
  counts?: Partial<Record<"prospect" | "leadScore" | "followUp" | "adCampaign" | "distributor" | "companyTargetState", number>>;
}

function fakeCtx(f: Fake): { ctx: ToolContext; sql: string[] } {
  const sql: string[] = [];
  const route = (text: string): unknown[] => {
    if (text.includes("first_bill")) return f.firstBill ?? [];
    if (text.includes('MIN(s."date") AS first, MAX(s."date") AS last')) return [f.range ?? { first: null, last: null }];
    if (text.includes("AS recent")) return f.activity ?? [];
    if (text.includes("FILTER (WHERE") && text.includes("AS b")) return f.movers ?? [];
    if (text.includes("AS day")) return f.days ?? [];
    if (text.includes("AS n,")) return [{ n: 0, paise: "0" }];
    if (text.includes('COUNT(DISTINCT s."accountId")')) return [f.totals ?? { total: "0", bills: 0, customers: 0 }];
    if (text.includes('SELECT s."id"')) return [{ id: "rec-1" }, { id: "rec-2" }];
    throw new Error(`unexpected query: ${text}`);
  };
  const count = (k: keyof NonNullable<Fake["counts"]>) => ({ count: async () => f.counts?.[k] ?? 0 });
  const tx = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...(values as Prisma.Sql[])).sql;
      sql.push(text);
      return Promise.resolve(route(text));
    },
    salesRecord: { groupBy: async () => [{ source: "FMS_SYNC", _count: { _all: 10 } }] },
    fmsSyncState: { findUnique: async () => null },
    prospect: count("prospect"),
    leadScore: count("leadScore"),
    followUp: count("followUp"),
    adCampaign: count("adCampaign"),
    distributor: count("distributor"),
    companyTargetState: count("companyTargetState"),
  } as unknown as ReadOnlyTx;
  return { ctx: { tx, companyId: "c1", today: "2026-12-18", now: new Date("2026-12-18T06:00:00Z"), fms: null }, sql };
}

const fig = (a: { figures: { label: string; value: unknown }[] }, label: string) => a.figures.find((x) => x.label.startsWith(label))?.value;
const DEC = { from: "2026-12-01", to: "2026-12-18", label: "This month" };
const NOV = { from: "2026-11-01", to: "2026-11-18", label: "Comparable earlier period" };

describe("customerCounts", () => {
  const rows = [
    { accountId: "a1", name: "Example Traders", total: "500000", bills: 3, first: ist("2026-05-02") },
    { accountId: "a2", name: "Kestrel Tools", total: "120050", bills: 1, first: ist("2026-12-05") },
  ];

  it("splits active customers into new and returning by their first stored bill", async () => {
    const { ctx, sql } = fakeCtx({ firstBill: rows, range: { first: ist("2026-04-01"), last: ist("2026-12-16") }, totals: { total: "620050", bills: 4, customers: 2 } });
    const { answer, evidence } = await customerCounts(ctx, DEC, {});
    expect(fig(answer, "Active customers")).toBe(2);
    expect(fig(answer, "New customers")).toBe(1);
    expect(fig(answer, "Returning customers")).toBe(1);
    expect(fig(answer, "Sales from new customers")).toBe(1200.5);
    expect(fig(answer, "Sales from returning customers")).toBe(5000);
    expect(answer.table?.rows.map((r) => r.customer)).toEqual(["Kestrel Tools"]);
    expect(answer.dateRanges).toEqual([DEC]);
    expect(answer.sources[0].kind).toBe("database");
    expect(answer.calculation.join(" ")).toMatch(/first bill = its earliest counted bill in ALL stored records/);
    expect(evidence).toEqual({ kind: "sales_records", ids: ["rec-1", "rec-2"] });
    // Only counted (non-cancelled) bills are read.
    expect(sql.find((s) => s.includes("first_bill"))).toMatch(/"cancelledAt" IS NULL/);
  });

  it("does not label anyone new when the period starts at (or before) the first stored record", async () => {
    const { ctx } = fakeCtx({ firstBill: rows, range: { first: ist("2026-04-01"), last: ist("2026-12-16") }, totals: { total: "620050", bills: 4, customers: 2 } });
    const { answer } = await customerCounts(ctx, { from: "2026-04-01", to: "2026-12-18", label: "FY 2026-27 to date" }, {});
    expect(fig(answer, "Active customers")).toBe(2);
    expect(fig(answer, "New customers")).toBeNull();
    expect(fig(answer, "Returning customers")).toBeNull();
    expect(answer.summary.join(" ")).toMatch(/can't be told apart/);
  });

  it("says plainly when nobody bought", async () => {
    const { ctx } = fakeCtx({ range: { first: ist("2026-04-01"), last: ist("2026-12-16") } });
    const { answer } = await customerCounts(ctx, DEC, {});
    expect(fig(answer, "Active customers")).toBe(0);
    expect(answer.summary[0]).toMatch(/No bills linked to a customer/);
  });
});

describe("customerMovers", () => {
  const rows = [
    { accountId: "a1", name: "Example Traders", a: "500000", b: "100000" },
    { accountId: "a2", name: "Kestrel Tools", a: "0", b: "300000" },
    { accountId: "a3", name: "Acme Works", a: "100", b: "100" },
  ];

  it("lists only the declining customers for a 'declining' question, with exact changes", async () => {
    const { ctx } = fakeCtx({ movers: rows });
    const { answer } = await customerMovers(ctx, DEC, NOV, 10, {}, "down");
    expect(answer.table?.rows).toEqual([{ customer: "Kestrel Tools", later: 0, earlier: 3000, change: -3000, changePct: -100 }]);
    expect(fig(answer, "Customers with higher sales")).toBe(1);
    expect(fig(answer, "Customers with lower sales")).toBe(1);
    expect(fig(answer, "Customers unchanged")).toBe(1);
    expect(fig(answer, "Customers who bought only in the earlier period")).toBe(1);
    expect(answer.dateRanges).toEqual([DEC, NOV]);
  });

  it("shows growth with a percentage only where the earlier period had sales", async () => {
    const { ctx } = fakeCtx({ movers: [...rows, { accountId: "a4", name: "Zephyr Supplies", a: "20000", b: "0" }] });
    const { answer } = await customerMovers(ctx, DEC, NOV, 10, {}, "up");
    expect(answer.table?.rows).toEqual([
      { customer: "Example Traders", later: 5000, earlier: 1000, change: 4000, changePct: 400 },
      { customer: "Zephyr Supplies", later: 200, earlier: 0, change: 200, changePct: null },
    ]);
  });

  it("reads the direction from the wording", () => {
    expect(moverDirection("which customers are buying less than last month")).toBe("down");
    expect(moverDirection("customers declining")).toBe("down");
    expect(moverDirection("customers growing this quarter")).toBe("up");
    expect(moverDirection("top 20 customers by growth")).toBe("up");
    expect(moverDirection("customers with the biggest change")).toBe("both");
  });
});

describe("salespersonActivity", () => {
  it("lists salespeople with no bill in the window; a blank Order Taken is not a salesperson", async () => {
    const { ctx } = fakeCtx({
      activity: [
        { person: null, last: ist("2026-06-01"), bills: 2, total: "1000", recent: 0, lastId: "r0" },
        { person: "Person B", last: ist("2026-08-01"), bills: 40, total: "9000000", recent: 0, lastId: "r1" },
        { person: "Person A", last: ist("2026-12-17"), bills: 90, total: "19000000", recent: 12, lastId: "r2" },
      ],
    });
    const { answer, evidence } = await salespersonActivity(ctx, 30);
    expect(fig(answer, "Salespeople with any stored bill")).toBe(2);
    expect(fig(answer, "With no bill in the last 30 days")).toBe(1);
    expect(answer.summary[0]).toMatch(/Person B \(latest 1 Aug 2026\)/);
    expect(answer.summary[0]).not.toMatch(/Person A/);
    expect(answer.table?.rows[1]).toMatchObject({ person: "Person B", lastBill: "2026-08-01", daysSince: 139, recent: 0 });
    expect(answer.dateRanges[0]).toMatchObject({ from: "2026-11-19", to: "2026-12-18" });
    expect(evidence).toEqual({ kind: "sales_records", ids: ["r0", "r1", "r2"] });
  });
});

describe("customerOrderFrequency", () => {
  const account = { id: "a1", name: "Example Traders" };

  it("measures gaps between order days (median, average, longest) and flags a long silence", async () => {
    const { ctx } = fakeCtx({
      totals: { total: "400000", bills: 5, customers: 1 },
      days: [
        { day: "2026-04-01", bills: 2, total: "100000" },
        { day: "2026-04-11", bills: 1, total: "100000" },
        { day: "2026-04-21", bills: 1, total: "100000" },
        { day: "2026-05-21", bills: 1, total: "100000" },
      ],
    });
    const { answer } = await customerOrderFrequency(ctx, account);
    expect(fig(answer, "Days with at least one bill")).toBe(4);
    expect(fig(answer, "Bills, all stored history")).toBe(5);
    expect(fig(answer, "Median gap")).toBe(10);
    expect(fig(answer, "Average gap")).toBe(16.7);
    expect(fig(answer, "Longest gap")).toBe(30);
    expect(fig(answer, "Days since latest bill")).toBe(211);
    expect(answer.summary[1]).toMatch(/more than twice the usual gap/);
    expect(answer.table?.rows[0]).toEqual({ day: "2026-05-21", gap: 30, bills: 1, sales: 1000 });
  });

  it("does not invent a frequency from a single order day", async () => {
    const { ctx } = fakeCtx({ totals: { total: "100000", bills: 2, customers: 1 }, days: [{ day: "2026-06-01", bills: 2, total: "100000" }] });
    const { answer } = await customerOrderFrequency(ctx, account);
    expect(fig(answer, "Median gap")).toBeNull();
    expect(fig(answer, "Average gap")).toBeNull();
    expect(answer.summary[0]).toMatch(/only one day/);
  });
});

describe("moduleRecords (leads, follow-ups, advertising, distributors)", () => {
  it("with no lead records, says so — and never answers with sales figures", async () => {
    const { ctx, sql } = fakeCtx({ counts: {} });
    const { answer, evidence } = await moduleRecords(ctx, "leads");
    expect(answer.answered).toBe(true);
    expect(answer.summary[0]).toMatch(/no lead \(prospect\) records/);
    expect(answer.summary[0]).toMatch(/does not mean the business has none/);
    expect(answer.summary[1]).toMatch(/Sales bills .* are not leads/);
    expect(answer.figures.every((f) => f.unit === "count" && f.value === 0)).toBe(true);
    expect(answer.figures.some((f) => f.unit === "INR")).toBe(false);
    expect(sql).toEqual([]); // no sales query at all
    expect(evidence).toBeNull();
  });

  it("reports the stored count when records exist", async () => {
    const { ctx } = fakeCtx({ counts: { adCampaign: 3, prospect: 7 } });
    const { answer } = await moduleRecords(ctx, "advertising");
    expect(answer.summary[0]).toBe("This app's database holds 3 advertising campaign record(s).");
    expect(fig(answer, "Prospects (leads)")).toBe(7);
  });

  it("picks the topic from the wording", () => {
    expect(moduleTopic("how many leads do we have")).toBe("leads");
    expect(moduleTopic("hot leads")).toBe("leads");
    expect(moduleTopic("advertising spend this month")).toBe("advertising");
    expect(moduleTopic("ad campaigns")).toBe("advertising");
    expect(moduleTopic("distributors in Gujarat")).toBe("distributors");
    expect(moduleTopic("follow-ups due today")).toBe("follow_ups");
    expect(moduleTopic("follow-ups for leads")).toBe("leads");
    expect(moduleTopic("target states")).toBe("target_markets");
  });
});
