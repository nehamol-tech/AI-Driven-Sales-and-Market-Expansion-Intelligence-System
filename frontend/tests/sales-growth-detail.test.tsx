import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComparablePeriodAnalysisDTO, SalesGrowthBasisDTO } from "@ai-sales/shared";
import {
  AiExplanationSection,
  ComparablePeriodSection,
  CompletedMonthsSection,
  WarningsBox,
  periodLabel,
} from "@/components/sales-growth/sales-growth-detail";
import { toDailyPoints } from "@/components/sales-growth/daily-comparison-chart";
import { DataFreshness } from "@/components/dashboard/data-freshness";

const data: ComparablePeriodAnalysisDTO = {
  generatedAt: "2026-12-05T04:30:00.000Z",
  saleDateBasis: "Sales are dated by the FMS Dispatched Date, in India time; cancelled bills are excluded.",
  dataFreshness: {
    saleDateBasis: "Dispatched Date basis",
    latestSaleDate: "2026-12-04",
    lastFmsSyncAt: "2026-12-05T04:25:00.000Z",
    syncError: null,
    rowsNotSynced: 0,
    rowProblems: [],
    rowNotices: [],
    lastImport: null,
  },
  current: { from: "2026-12-01", to: "2026-12-04", days: 4, sales: "3304785", orders: 78, averageOrderValue: "42369", averageDailySales: "826196", customers: 67 },
  previous: { from: "2026-11-01", to: "2026-11-04", days: 4, sales: "2724745", orders: 58, averageOrderValue: "46978", averageDailySales: "681186", customers: 52 },
  difference: "580040",
  growthPct: 21.29,
  today: { date: "2026-12-05", sales: "15000", orders: 1 },
  includesToday: false,
  days: [
    { day: 1, currentDate: "2026-12-01", currentSales: "648830", currentOrders: 16, previousDate: "2026-11-01", previousSales: "0", previousOrders: 0 },
    { day: 2, currentDate: "2026-12-02", currentSales: "588017", currentOrders: 17, previousDate: "2026-11-02", previousSales: "1056754", previousOrders: 16 },
  ],
  highestDay: { current: { date: "2026-12-04", sales: "1098248", orders: 23 }, previous: { date: "2026-11-02", sales: "1056754", orders: 16 } },
  lowestDay: { current: { date: "2026-12-02", sales: "588017", orders: 17 }, previous: { date: "2026-11-01", sales: "0", orders: 0 } },
  newVsRepeat: {
    current: { new: { customers: 2, orders: 2, sales: "38055" }, repeat: { customers: 65, orders: 76, sales: "3266730" } },
    previous: { new: { customers: 3, orders: 4, sales: "134221" }, repeat: { customers: 49, orders: 54, sales: "2590524" } },
  },
  customers: {
    rows: [
      { accountId: "a1", name: "Sample Tools & Metals", currentSales: "305620", previousSales: "308688", change: "-3068", currentOrders: 2, previousOrders: 2, shareOfCurrentPct: 9.25, isNew: false },
      { accountId: null, name: "Fresh Co", currentSales: "20000", previousSales: "0", change: "20000", currentOrders: 1, previousOrders: 0, shareOfCurrentPct: 0.61, isNew: true },
    ],
    total: 102,
  },
  products: {
    rows: [
      {
        product: "R (3.15)",
        currentBills: 30,
        previousBills: 28,
        currentQuantity: [{ unit: "Box", quantity: 390 }],
        previousQuantity: [{ unit: "Box", quantity: 360 }],
        currentBillValue: "2038483",
        previousBillValue: "1900000",
        shareOfCurrentBillsPct: 38.46,
        currentSingleProductSales: "372202",
      },
    ],
    total: 55,
    billsWithoutProducts: 1,
    unreadableLines: 1,
  },
  repeatedBillNumbers: [],
  warnings: [],
};

describe("Sales Growth page sections", () => {
  it("labels periods in India dates", () => {
    expect(periodLabel("2026-12-01", "2026-12-04")).toBe("1–4 Dec 2026");
    expect(periodLabel("2026-12-01", "2026-12-01")).toBe("1 Dec 2026");
  });

  it("shows every comparable-period KPI: both totals, the ₹ change, growth, orders, AOV, daily average and today apart", () => {
    const html = renderToStaticMarkup(<ComparablePeriodSection data={data} />);
    expect(html).toContain("Comparable period: 1–4 Dec 2026 vs 1–4 Nov 2026");
    expect(html).toContain("₹33,04,785");
    expect(html).toContain("₹27,24,745");
    expect(html).toContain("+₹5,80,040");
    expect(html).toContain("+21.29%");
    expect(html).toContain("Average order value");
    expect(html).toContain("₹42,369");
    expect(html).toContain("Average daily sales");
    expect(html).toContain("₹8,26,196");
    expect(html).toContain("no sales synced for today yet");
    expect(html).toContain("Daily sales");
    expect(html).toContain("Daily orders");
  });

  it("shows highest/lowest days, new vs repeat customers, customer shares and the product breakdown", () => {
    const html = renderToStaticMarkup(<ComparablePeriodSection data={data} />);
    expect(html).toContain("₹10,98,248");
    expect(html).toContain("New vs repeat customers");
    expect(html).toContain("₹38,055");
    expect(html).toContain("Sample Tools &amp; Metals");
    expect(html).toContain("9.25%");
    expect(html).toContain('href="/leads/accounts/a1"');
    expect(html).toContain("R (3.15)");
    expect(html).toContain("390 Box");
    expect(html).toContain("exact rupee sales per product aren&#x27;t available");
  });

  it("says growth can't be computed instead of inventing one when last month had no sales", () => {
    const html = renderToStaticMarkup(<ComparablePeriodSection data={{ ...data, growthPct: null }} />);
    expect(html).toContain("Not computable");
  });

  it("turns the day list into chart points, null past a shorter last month", () => {
    const points = toDailyPoints([...data.days, { day: 3, currentDate: "2026-03-30", currentSales: "5", currentOrders: 1, previousDate: null, previousSales: null, previousOrders: null }], "sales");
    expect(points.map((p) => [p.day, p.current, p.previous])).toEqual([
      [1, 648830, 0],
      [2, 588017, 1056754],
      [3, 5, null],
    ]);
  });

  it("shows warnings prominently and nothing when there are none", () => {
    expect(renderToStaticMarkup(<WarningsBox warnings={["Bill No. 3952 (₹24,892) is in the FMS sheet but not in the dashboard"]} />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<WarningsBox warnings={[]} />)).toBe("");
  });

  it("keeps the AI explanation's verified facts apart from unverified reasons", () => {
    const html = renderToStaticMarkup(
      <AiExplanationSection
        narrative={{ method: "RULE_BASED", summary: "Sales are up 21.29%.", possibleReasons: ["Timing of orders."], recommendations: ["Call lapsed customers."] }}
        facts={["1–4 Dec 2026: ₹33,04,785 from 78 orders."]}
        isLoading={false}
        error={null}
      />,
    );
    expect(html).toContain("Rule-based summary");
    expect(html).toContain("Verified facts");
    expect(html).toContain("(not verified)");
    expect(html).toContain("Call lapsed customers.");
  });

  it("keeps the completed-month growth as its own section, with the month in progress marked not counted", () => {
    const basis: SalesGrowthBasisDTO = {
      recentMonths: [
        { monthKey: "2026-10", revenue: "15156575", orderCount: 443 },
        { monthKey: "2026-11", revenue: "17750362", orderCount: 461 },
      ],
      priorMonths: [
        { monthKey: "2026-07", revenue: "20270006", orderCount: 565 },
        { monthKey: "2026-08", revenue: "19410801", orderCount: 509 },
        { monthKey: "2026-09", revenue: "17769753", orderCount: 450 },
      ],
      recentAverage: "16453469",
      priorAverage: "19150187",
      ongoingMonth: { monthKey: "2026-12", revenue: "3304785", orderCount: 78, throughDate: "2026-12-04" },
    };
    const html = renderToStaticMarkup(<CompletedMonthsSection growthPct={-14.1} basis={basis} />);
    expect(html).toContain("Monthly growth (completed months)");
    expect(html).toContain("-14.1%");
    expect(html).toContain("₹1,64,53,469");
    expect(html).toContain("In progress");
    expect(renderToStaticMarkup(<CompletedMonthsSection growthPct={null} basis={null} />)).toContain("Not enough completed months");
  });

  it("warns when the last FMS sync is stale or missing", () => {
    const now = Date.parse("2026-12-05T05:30:00Z");
    expect(renderToStaticMarkup(<DataFreshness freshness={data.dataFreshness} now={Date.parse("2026-12-05T04:30:00Z")} />)).not.toContain("out of date");
    expect(renderToStaticMarkup(<DataFreshness freshness={data.dataFreshness} now={now} />)).toContain("out of date");
    expect(renderToStaticMarkup(<DataFreshness freshness={{ ...data.dataFreshness, lastFmsSyncAt: null }} now={now} />)).toContain("No FMS sync has finished");
  });

  it("shows a failed sync as an error, with how old the figures are", () => {
    const html = renderToStaticMarkup(
      <DataFreshness
        freshness={{ ...data.dataFreshness, syncError: { at: "2026-12-05T05:30:00.000Z", message: "FMS API responded with HTTP 500" } }}
        now={Date.parse("2026-12-05T05:31:00Z")}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("FMS sync failed at");
    expect(html).toContain("FMS API responded with HTTP 500");
    expect(html).toContain("Figures are as of the last successful sync");
  });

  it("lists sheet rows the sync couldn't import, by bill number", () => {
    const html = renderToStaticMarkup(
      <DataFreshness
        freshness={{ ...data.dataFreshness, rowsNotSynced: 2, rowProblems: ['Bill No. 3932: Missing required field: "Bill Amount"', 'Bill No. 3952: Missing required field: "Customer Name"'] }}
        now={Date.parse("2026-12-05T04:30:00Z")}
      />,
    );
    expect(html).toContain("2 FMS sheet rows can&#x27;t be synced");
    expect(html).toContain("Bill No. 3952");
  });

  it("shows the last import with how many new bills it brought in", () => {
    const html = renderToStaticMarkup(
      <DataFreshness
        freshness={{ ...data.dataFreshness, lastImport: { at: "2026-12-07T06:20:00.000Z", inserted: 40, updated: 0, cancelled: 0, insertedBills: ["3968"] } }}
        now={Date.parse("2026-12-05T04:30:00Z")}
      />,
    );
    expect(html).toContain("Last import 7 Dec, 11:50 am IST: 40 new bills imported");
  });

  it("lists bills counted without a Customer Name so the name can be filled in", () => {
    const html = renderToStaticMarkup(
      <DataFreshness
        freshness={{ ...data.dataFreshness, rowNotices: ['Bill No. 3952: Customer Name is blank in the FMS sheet — counted as "Customer name missing (Bill No. 3952)" until it\x27s filled in'] }}
        now={Date.parse("2026-12-05T04:30:00Z")}
      />,
    );
    expect(html).toContain("1 bill has no Customer Name in the FMS sheet — counted in sales");
    expect(html).toContain("Bill No. 3952");
  });
});
