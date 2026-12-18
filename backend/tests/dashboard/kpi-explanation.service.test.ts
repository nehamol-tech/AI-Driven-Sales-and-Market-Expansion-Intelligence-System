import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AIProvider } from "../../src/lib/ai/ai-provider.interface.js";
import {
  customerDeclineReason,
  clearKpiExplanationCache,
  explainActiveDistributors,
  explainMonthToDate,
  explainOverdueBills,
  explainSalesActivity,
  explainSalesGrowth,
  getKpiExplanation,
  kpiWindows,
  type ExplainOrder,
  type KpiExplanationPrismaDeps,
} from "../../src/modules/dashboard/kpi-explanation.service.js";
import { findUnsupportedNumbers, parseAIKpiExplanation } from "../../src/modules/dashboard/kpi-explanation.prompt.js";
import type { LoadOverdueResult } from "../../src/modules/opportunities/overdue.service.js";

// 4 Dec 2026, 10:00 India time.
const NOW = new Date("2026-12-04T04:30:00Z");

/** An order dated at India-time midnight `daysAgo` days before NOW's date — how FMS-synced orders are stored. */
function order(daysAgo: number, value: number, customer: string, extra: Partial<ExplainOrder> = {}): ExplainOrder {
  const date = new Date(Date.parse("2026-12-04T00:00:00+05:30") - daysAgo * 86_400_000);
  return {
    date,
    orderValue: value,
    customerName: customer,
    accountId: `acc_${customer}`,
    accountName: customer,
    productId: null,
    productName: null,
    distributorId: null,
    billNo: `B${daysAgo}${customer}`,
    productAndQty: "R (2.50) - 5 Box",
    externalRef: null,
    ...extra,
  };
}

describe("kpiWindows", () => {
  it("covers whole India-time days: today plus the 29 before, then the 30 before that", () => {
    const w = kpiWindows(NOW);
    expect(w.inRecent(order(0, 1, "a").date)).toBe(true);
    expect(w.inRecent(order(29, 1, "a").date)).toBe(true);
    expect(w.inRecent(order(30, 1, "a").date)).toBe(false);
    expect(w.inPrior(order(30, 1, "a").date)).toBe(true);
    expect(w.inPrior(order(59, 1, "a").date)).toBe(true);
    expect(w.inPrior(order(60, 1, "a").date)).toBe(false);
    expect(w.recentLabel).toBe("5 Nov 2026 – 4 Dec 2026");
  });
});

describe("explainSalesActivity", () => {
  const orders = [
    order(100, 1000, "Old"),
    order(40, 500, "Lapsed"),
    order(35, 300, "Steady"),
    order(5, 300, "Steady"),
    order(3, 900, "Newbie"),
  ];

  it("compares the running total today with 30 days ago and explains it with the 30-day activity", () => {
    const { dto } = explainSalesActivity("total-sales", orders, 1, NOW);
    expect(dto.current.value).toBe("3000");
    expect(dto.previous.value).toBe("1800");
    expect(dto.changePct).toBe(66.7);
    expect(dto.direction).toBe("increased");
    expect(dto.verifiedFacts).toContain("Last 30 days (5 Nov 2026 – 4 Dec 2026): 2 orders worth ₹1,200.");
    expect(dto.verifiedFacts).toContain("Previous 30 days (6 Oct 2026 – 4 Nov 2026): 2 orders worth ₹800.");
    expect(dto.verifiedFacts.some((f) => f.includes("1 customer placed their first-ever order") && f.includes("₹900"))).toBe(true);
    expect(dto.verifiedFacts.some((f) => f.startsWith("1 customer who ordered in the previous 30 days (₹500 then)"))).toBe(true);
    expect(dto.verifiedFacts.some((f) => f.startsWith("1 bill dated in the last 30 days was cancelled"))).toBe(true);
  });

  it("ranks customers by the size of their change and links each to its account", () => {
    const { dto } = explainSalesActivity("total-sales", orders, 0, NOW);
    const customers = dto.tables.find((t) => t.id === "customers")!;
    expect(customers.rows.map((r) => r.cells.customer)).toEqual(["Newbie", "Lapsed"]);
    expect(customers.rows[0].href).toBe("/leads/accounts/acc_Newbie");
  });

  it("says plainly that products can't be broken down when orders aren't linked to catalog products", () => {
    const { dto } = explainSalesActivity("total-sales", orders, 0, NOW);
    expect(dto.tables.some((t) => t.id === "products")).toBe(false);
    expect(dto.evidenceGaps[0]).toContain("not linked to catalog products");
  });

  it("adds a product table only when orders are linked to products", () => {
    const linked = [order(5, 400, "A", { productId: "p1", productName: "Rod" }), order(40, 100, "A", { productId: "p1", productName: "Rod" })];
    const { dto } = explainSalesActivity("total-sales", linked, 0, NOW);
    const products = dto.tables.find((t) => t.id === "products")!;
    expect(products.rows[0].cells).toMatchObject({ product: "Rod", recent: 400, prior: 100, change: 300 });
  });

  it("counts orders, not value, for the Orders KPI", () => {
    const { dto } = explainSalesActivity("orders", orders, 0, NOW);
    expect(dto.current.value).toBe("5");
    expect(dto.previous.value).toBe("3");
  });

  it("returns an explicit insufficient-data explanation with no orders, and skips the AI", () => {
    const { dto, aiEligible } = explainSalesActivity("total-sales", [], 0, NOW);
    expect(dto.current.value).toBeNull();
    expect(dto.direction).toBe("unknown");
    expect(aiEligible).toBe(false);
  });
});

describe("explainSalesGrowth", () => {
  function monthsOfOrders(values: number[]): ExplainOrder[] {
    // One order mid-month for each month ending with December 2026.
    return values.map((v, i) => {
      const month = 12 - (values.length - 1 - i);
      return { ...order(0, v, "C"), date: new Date(`2026-${String(month).padStart(2, "0")}-15T00:00:00Z`) };
    });
  }

  it("compares the completed months (Oct–Nov) with the full quarter before (Jul–Sep)", () => {
    const { dto } = explainSalesGrowth(monthsOfOrders([100, 100, 100, 200, 200, 10]), NOW, null);
    expect(dto.changePct).toBe(100);
    expect(dto.current.value).toBe("200");
    expect(dto.previous.value).toBe("100");
    expect(dto.comparisonLabel).toBe("Oct 2026 – Nov 2026 vs Jul 2026 – Sept 2026 (completed months only)");
    expect(dto.warnings).toEqual([]);
    expect(dto.tables[0].rows.map((r) => [r.cells.month, r.cells.group])).toEqual([
      ["Jul 2026", "Earlier quarter"],
      ["Aug 2026", "Earlier quarter"],
      ["Sept 2026", "Earlier quarter"],
      ["Oct 2026", "Latest completed months"],
      ["Nov 2026", "Latest completed months"],
      ["Dec 2026", "In progress — not counted"],
    ]);
  });

  it("never counts the unfinished month: a tiny December doesn't move the rate", () => {
    const small = explainSalesGrowth(monthsOfOrders([100, 100, 100, 100, 100, 1]), NOW, null).dto;
    const big = explainSalesGrowth(monthsOfOrders([100, 100, 100, 100, 100, 999]), NOW, null).dto;
    expect(small.changePct).toBe(0);
    expect(big.changePct).toBe(0);
    expect(small.verifiedFacts.some((f) => f.startsWith("Dec 2026 is still in progress") && f.includes("not counted"))).toBe(true);
  });

  it("buckets months in India time: an order dated 1 Nov IST is November, not October", () => {
    const orders = monthsOfOrders([100, 100, 100, 100, 100, 0]);
    orders.push({ ...order(0, 100, "C"), date: new Date("2026-10-31T18:30:00Z") });
    const { dto } = explainSalesGrowth(orders, NOW, null);
    expect(dto.calculation.steps.find((s) => s.label === "Nov 2026")?.value).toBe("200");
    expect(dto.calculation.steps.find((s) => s.label === "Oct 2026")?.value).toBe("100");
  });

  it("shows which customers drove the change, per month", () => {
    const orders = [...monthsOfOrders([100, 100, 100, 100, 100, 0]), { ...order(0, 600, "Big"), date: new Date("2026-10-10T00:00:00Z") }];
    const { dto } = explainSalesGrowth(orders, NOW, null);
    const customers = dto.tables.find((t) => t.id === "customers")!;
    expect(customers.rows[0].cells).toMatchObject({ customer: "Big", recent: 300, prior: 0, change: 300 });
    expect(dto.explanation.recommendations.length).toBeGreaterThan(0);
  });

  it("notes when the card's cached value differs from the live recalculation", () => {
    const { dto } = explainSalesGrowth(monthsOfOrders([100, 100, 100, 200, 200, 10]), NOW, 80);
    expect(dto.verifiedFacts.some((f) => f.includes("card shows 80%") && f.includes("now gives 100%"))).toBe(true);
  });

  it("is insufficient when history doesn't reach back to the earlier quarter", () => {
    const { dto, aiEligible } = explainSalesGrowth(monthsOfOrders([100, 100]), NOW, null);
    expect(dto.current.value).toBeNull();
    expect(aiEligible).toBe(false);
  });
});

// 5 Dec 2026, 10:00 India time: 1–4 Dec are the completed days. order(n) counts back from 4 Dec.
const DEC_5 = new Date("2026-12-05T04:30:00Z");

describe("explainMonthToDate", () => {
  // Dec 1–4 = 3..0 days before 4 Dec; Nov 1–4 = 33..30 (November has 30 days); today = -1.
  const orders = [
    order(0, 500, "A"),
    order(3, 1000, "B"),
    order(30, 400, "A"),
    order(33, 300, "C"),
    order(34, 9999, "Z"), // 31 Oct — outside both windows
  ];
  const withToday = [...orders, order(-1, 7777, "T")]; // a 5 Dec sale has synced

  it("runs to the latest sale (4 Dec): 1–4 Dec vs 1–4 Nov, with totals, difference, growth and order counts", () => {
    const { dto } = explainMonthToDate(orders, DEC_5, null);
    expect(dto.kpi).toBe("month-to-date");
    expect(dto.comparisonLabel).toBe("1–4 Dec 2026 vs 1–4 Nov 2026 (same 4 days)");
    expect(dto.current.value).toBe("1500");
    expect(dto.previous.value).toBe("700");
    expect(dto.changePct).toBe(114.29);
    const steps = Object.fromEntries(dto.calculation.steps.map((s) => [s.label, s.value]));
    expect(steps["Orders, 1–4 Dec 2026"]).toBe("2");
    expect(steps["Orders, 1–4 Nov 2026"]).toBe("2");
    expect(steps.Difference).toBe("800");
    expect(dto.tables[0].rows.map((r) => [r.cells.day, r.cells.previous, r.cells.current])).toEqual([
      [1, 300, 1000],
      [2, 0, 0],
      [3, 0, 0],
      [4, 400, 500],
    ]);
  });

  it("says the comparison runs to the latest sale date and moves forward by itself", () => {
    const { dto } = explainMonthToDate(orders, DEC_5, null);
    expect(dto.verifiedFacts.some((f) => f.includes("latest sale on file is dated 4 Dec 2026") && f.includes("automatically"))).toBe(true);
    expect(dto.warnings).toEqual([]);
  });

  it("once a 5 Dec sale has synced, compares 1–5 Dec with 1–5 Nov and flags today as in progress", () => {
    const { dto } = explainMonthToDate(withToday, DEC_5, null);
    expect(dto.comparisonLabel).toBe("1–5 Dec 2026 vs 1–5 Nov 2026 (same 5 days)");
    expect(dto.current.value).toBe("9277");
    expect(dto.previous.value).toBe("700");
    expect(dto.verifiedFacts.some((f) => f.includes("runs to today") && f.includes("₹7,777"))).toBe(true);
    expect(dto.warnings.some((w) => w.includes("still in progress"))).toBe(true);
  });

  it("lists products from the FMS text as bill counts, never rupees", () => {
    const { dto } = explainMonthToDate(orders, DEC_5, null);
    const products = dto.tables.find((t) => t.id === "products")!;
    expect(products.columns.every((c) => c.format !== "currency")).toBe(true);
    expect(products.rows[0].cells).toMatchObject({ product: "R (2.50)", recent: 2, prior: 2, change: 0 });
  });

  it("warns when the FMS sheet can't be read, instead of failing", () => {
    const { dto } = explainMonthToDate(orders, DEC_5, { status: "unavailable", message: "HTTP 500" });
    expect(dto.warnings.some((w) => w.includes("couldn't be read") && w.includes("server log"))).toBe(true);
    expect(JSON.stringify(dto)).not.toContain("HTTP 500"); // upstream text stays in the server log
  });

  it("on the 1st compares the 1st with the 1st of last month", () => {
    const { dto } = explainMonthToDate(orders, new Date("2026-12-01T04:30:00Z"), null);
    expect(dto.comparisonLabel).toBe("1 Dec 2026 vs 1 Nov 2026 (same 1 day)");
    expect(dto.current.value).toBe("1000");
    expect(dto.previous.value).toBe("300");
  });

  it("is insufficient with no sales at all", () => {
    const { dto, aiEligible } = explainMonthToDate([], DEC_5, null);
    expect(dto.current.value).toBeNull();
    expect(aiEligible).toBe(false);
  });
});

describe("getKpiExplanation month-to-date sheet check", () => {
  const row = (billNo: string, customer: string, amount: string, date: string) => ({
    "Bill No.": billNo,
    "टाइमस्टैम्प": `${date} 11:00:00`,
    "Customer Name": customer,
    "Bill Amount": amount,
    "Dispatched Date": `${date} 00:00:00`,
  });

  it("attributes every difference between the sheet and the dashboard to a specific bill", async () => {
    clearKpiExplanationCache();
    const rows = [
      row("101", "A", "500", "2026-12-04"),
      { ...row("102", "B", "250", "2026-12-02"), "Dispatched Date": "" }, // no Dispatched Date — the sync rejects it
      row("103", "CANCELLED", "", "2026-12-03"),
      row("201", "A", "400", "2026-11-04"),
    ];
    const records = [
      { date: new Date("2026-12-03T18:30:00Z"), orderValue: "500", customerName: "A", externalRef: "101|2026-12-04 11:00:00", metadata: { fms: { billNo: "101" } } },
      { date: new Date("2026-11-03T18:30:00Z"), orderValue: "400", customerName: "A", externalRef: "201|2026-11-04 11:00:00", metadata: { fms: { billNo: "201" } } },
    ];
    const deps: KpiExplanationPrismaDeps = {
      salesRecord: { findMany: async () => records, count: async () => 0 },
      distributor: { findMany: async () => [] },
      product: { findMany: async () => [] },
    };
    const ai: AIProvider = { generateCompletion: vi.fn(async () => ({ content: "not json" })) } as any;
    const dto = await getKpiExplanation(deps, ai, {
      companyId: "c1",
      kpi: "month-to-date",
      now: DEC_5,
      loadSheet: async () => ({ status: "ok", rows, fetchedAt: "2026-12-04T04:25:00.000Z" }),
    });
    expect(dto.current.value).toBe("500");
    expect(dto.dataAsOf).toBe("2026-12-04T04:25:00.000Z");
    expect(dto.warnings.some((w) => w.startsWith("Bill No. 102 (₹250) is in the FMS sheet") && w.includes("Dispatched Date"))).toBe(true);
    expect(dto.verifiedFacts.some((f) => f.includes("Bill No. 103") && f.includes("CANCELLED"))).toBe(true);
    expect(dto.verifiedFacts.some((f) => f.includes("adds up to ₹750") && f.includes("₹500"))).toBe(true);
    expect(dto.verifiedFacts.some((f) => f.includes("1–4 Nov 2026") && f.includes("exact match"))).toBe(true);
  });
});

describe("explainActiveDistributors", () => {
  it("never invents an earlier count — status history isn't stored", () => {
    const { dto } = explainActiveDistributors([{ id: "d1", name: "North", status: "ACTIVE", onboardedAt: new Date("2026-11-20T00:00:00Z"), createdAt: new Date("2026-11-01T00:00:00Z") }], [], NOW);
    expect(dto.current.value).toBe("1");
    expect(dto.previous.value).toBeNull();
    expect(dto.previousUnavailableReason).toContain("not a history of status changes");
    expect(dto.verifiedFacts).toContain("1 active distributor was onboarded in the last 30 days: North.");
  });
});

describe("explainOverdueBills", () => {
  function loaded(): Extract<LoadOverdueResult, { status: "ok" }> {
    const bill = (billNo: string, days: number, balance: string) => ({
      billNo,
      billDate: "2026-07-01 10:00:00",
      dueDate: "2026-08-01 00:00:00",
      daysOverdue: days,
      billAmount: balance,
      balanceDue: balance,
      paidAmount: null,
      customerName: "x",
    });
    const parsed = (billNo: string, lastFollowUpDate: string) => ({
      billNo,
      billDate: "2026-07-01 10:00:00",
      customerName: "x",
      billAmountPaise: 0,
      balanceDuePaise: 0,
      dueDate: "",
      isOverdue: true,
      paymentReceivedPaise: null,
      dueDays: "",
      finalStatus: "Overdue",
      lastFollowUpDate,
      lastFollowUpStage: lastFollowUpDate === "---" ? "---" : "Reminder 1",
      followUpMode: "",
      customerCaption: "",
      dateReceived: "",
    });
    return {
      status: "ok",
      bills: [parsed("1", "---"), parsed("2", "2026-11-01 09:00:00"), parsed("3", "---")],
      built: {
        accounts: [
          { accountId: "a1", customerCode: "C1", totalOutstanding: "900.00", overdueAmount: "900.00", daysOverdue: 120, overdueBills: [bill("1", 120, "600.00"), bill("2", 10, "300.00")], orderTakenBy: [] },
          { accountId: "a2", customerCode: null, totalOutstanding: "100.00", overdueAmount: "100.00", daysOverdue: 45, overdueBills: [bill("3", 45, "100.00")], orderTakenBy: [] },
        ],
        unlinked: { bills: 2, amountPaise: 5000 },
      },
      names: new Map([
        ["a1", "Acme"],
        ["a2", "Beta"],
      ]),
      syncedOrders: new Map() as never,
      asOfDate: "2026-12-04",
      fetchedAt: "2026-12-04T04:00:00.000Z",
      sheetRowCount: 3,
      codesAvailable: true,
    };
  }

  it("matches the card total and breaks it down by age, customer and bill", () => {
    const { dto } = explainOverdueBills(loaded(), NOW);
    expect(dto.current.value).toBe("1000.00");
    expect(dto.previous.value).toBeNull();
    expect(dto.verifiedFacts[0]).toBe("₹1,000 is overdue across 3 bills from 2 customers, as of 2026-12-04.");
    expect(dto.tables.find((t) => t.id === "age")!.rows.map((r) => r.cells.bills)).toEqual([1, 1, 0, 1]);
    const bills = dto.tables.find((t) => t.id === "bills")!;
    expect(bills.rows[0].cells.billNo).toBe("1");
    expect(bills.rows[0].href).toBe("/opportunities/overdue/bills/1?account=a1");
    expect(dto.tables.find((t) => t.id === "accounts")!.rows[0].href).toBe("/opportunities/overdue/a1");
  });

  it('treats the sheet\'s "---" placeholder as no follow-up recorded', () => {
    const { dto } = explainOverdueBills(loaded(), NOW);
    expect(dto.verifiedFacts).toContain("2 overdue bills worth ₹700 have no follow-up recorded in the sheet.");
    const bills = dto.tables.find((t) => t.id === "bills")!;
    expect(bills.rows.find((r) => r.cells.billNo === "1")!.cells.followUp).toBeNull();
    expect(bills.rows.find((r) => r.cells.billNo === "2")!.cells.followUp).toBe("2026-11-01 · Reminder 1");
  });

  it("reports unmatched bills separately instead of adding them to the total", () => {
    const { dto } = explainOverdueBills(loaded(), NOW);
    expect(dto.verifiedFacts.some((f) => f.startsWith("2 further overdue bills worth ₹50 could not be matched"))).toBe(true);
  });
});

describe("AI answer validation", () => {
  const evidence = "Total sales ₹14,33,52,480; 454 orders; up 8.4%";

  it("accepts numbers copied from the evidence, in any thousands grouping", () => {
    const answer = { summary: "Sales reached ₹143,352,480 from 454 orders, up 8.4% over 3 months.", possibleReasons: [], recommendations: ["Call 2 customers."] };
    expect(findUnsupportedNumbers(answer, evidence)).toEqual([]);
  });

  it("rejects an answer that cites a number not in the evidence", () => {
    const raw = JSON.stringify({ summary: "Sales grew 25% thanks to 600 new orders.", possibleReasons: [], recommendations: ["Keep going."] });
    expect(parseAIKpiExplanation(raw, evidence)).toBeNull();
  });

  it("rejects malformed JSON or a missing recommendation list", () => {
    expect(parseAIKpiExplanation("not json", evidence)).toBeNull();
    expect(parseAIKpiExplanation(JSON.stringify({ summary: "x", possibleReasons: [] }), evidence)).toBeNull();
  });
});

describe("getKpiExplanation", () => {
  beforeEach(() => clearKpiExplanationCache());

  function deps(rows: unknown[]): KpiExplanationPrismaDeps {
    return {
      salesRecord: { findMany: vi.fn(async () => rows), count: vi.fn(async () => 0) },
      distributor: { findMany: vi.fn(async () => []) },
      product: { findMany: vi.fn(async () => []) },
    };
  }
  const rows = [
    { date: order(5, 300, "A").date, orderValue: "300", customerName: "A", accountId: "acc_A", metadata: { fms: { billNo: "9" } }, account: { name: "A" } },
    { date: order(40, 100, "A").date, orderValue: "100", customerName: "A", accountId: "acc_A", metadata: null, account: { name: "A" } },
  ];

  it("uses a validated AI answer", async () => {
    const ai: AIProvider = {
      name: "test",
      generateCompletion: vi.fn(async () => ({
        content: JSON.stringify({ summary: "Sales rose to ₹400.", possibleReasons: ["A may have needed more stock."], recommendations: ["Thank A."] }),
      })),
    };
    const dto = await getKpiExplanation(deps(rows), ai, { companyId: "c1", kpi: "total-sales", now: NOW });
    expect(dto.explanation).toEqual({ method: "AI", summary: "Sales rose to ₹400.", possibleReasons: ["A may have needed more stock."], recommendations: ["Thank A."] });
  });

  it("retries once, then falls back to the rule-based narrative when the AI invents numbers", async () => {
    const ai: AIProvider = {
      name: "test",
      generateCompletion: vi.fn(async () => ({ content: JSON.stringify({ summary: "Sales rose 999%.", possibleReasons: [], recommendations: ["x"] }) })),
    };
    const dto = await getKpiExplanation(deps(rows), ai, { companyId: "c1", kpi: "total-sales", now: NOW });
    expect(ai.generateCompletion).toHaveBeenCalledTimes(2);
    expect(dto.explanation.method).toBe("RULE_BASED");
  });

  it("caches per company and KPI so re-opening a card makes no new queries or AI calls", async () => {
    const ai: AIProvider = { name: "test", generateCompletion: vi.fn(async () => ({ content: "bad" })) };
    const d = deps(rows);
    await getKpiExplanation(d, ai, { companyId: "c1", kpi: "orders", now: NOW });
    await getKpiExplanation(d, ai, { companyId: "c1", kpi: "orders", now: new Date(NOW.getTime() + 60_000) });
    expect(d.salesRecord.findMany).toHaveBeenCalledTimes(1);
    expect(ai.generateCompletion).toHaveBeenCalledTimes(2); // first request: one call + one retry
  });

  it("explains an unconfigured FMS integration instead of failing", async () => {
    const ai: AIProvider = { name: "test", generateCompletion: vi.fn() };
    const dto = await getKpiExplanation(deps([]), ai, { companyId: "c1", kpi: "overdue-bills", now: NOW, loadOverdue: null });
    expect(dto.current.value).toBeNull();
    expect(dto.evidenceGaps[0]).toContain("not configured");
    expect(ai.generateCompletion).not.toHaveBeenCalled();
  });
});

describe("customer decline wording", () => {
  it("never says a customer hasn't ordered when they have at least one order", () => {
    expect(
      customerDeclineReason({ name: "Sample Tools & Metals", recentCount: 2, recentValue: 305620, priorValue: 838744, recentLabel: "this month", recentPeriod: "1–7 Dec 2026", priorLabel: "1–7 Nov 2026" }),
    ).toBe("Sample Tools & Metals has placed 2 orders this month (1–7 Dec 2026: ₹3,05,620), but purchases are ₹5,33,124 lower than the comparison period (1–7 Nov 2026: ₹8,38,744).");
    expect(customerDeclineReason({ name: "A", recentCount: 1, recentValue: 100, priorValue: 300, recentLabel: "this month", priorLabel: "last month" })).toContain("has placed an order this month");
  });

  it("gives the no-order wording only to a customer with no orders in the period", () => {
    const text = customerDeclineReason({ name: "Gone Co", recentCount: 0, recentValue: 0, priorValue: 5000, recentLabel: "this month", priorLabel: "1–7 Nov 2026" });
    expect(text).toBe("Gone Co has not placed an order this month yet; they bought ₹5,000 in 1–7 Nov 2026.");
  });

  it("in the same-dates explanation, describes the biggest decliner who still ordered as having ordered", () => {
    // Dec 1–4 vs Nov 1–4 (latest sale 4 Dec). "Big" ordered in both periods, less this month; nobody else declined more.
    const orders = [order(1, 300000, "Big"), order(32, 800000, "Big"), order(31, 100, "Small"), order(0, 50, "Small")];
    const { dto } = explainMonthToDate(orders, DEC_5, null);
    const all = [...dto.explanation.possibleReasons, ...dto.verifiedFacts].join("\n");
    expect(all).toContain("Big has placed an order this month (1–4 Dec 2026: ₹3,00,000), but purchases are ₹5,00,000 lower than the comparison period (1–4 Nov 2026: ₹8,00,000).");
    expect(all).not.toMatch(/Big[^\n]*not (yet )?placed/);
  });

  it("in the same-dates explanation, says a decliner with no order this month hasn't ordered", () => {
    const orders = [order(31, 800000, "Gone"), order(0, 50, "Small")];
    const { dto } = explainMonthToDate(orders, DEC_5, null);
    expect(dto.explanation.possibleReasons.join("\n")).toContain("Gone has not placed an order this month (1–4 Dec 2026) yet; they bought ₹8,00,000 in 1–4 Nov 2026.");
  });
});
