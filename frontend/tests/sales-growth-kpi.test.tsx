import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { MonthToDateSalesDTO } from "@ai-sales/shared";
import { SalesGrowthKpi } from "@/components/dashboard/sales-growth-kpi";

const up: MonthToDateSalesDTO = {
  current: { from: "2026-12-01", to: "2026-12-04", sales: "3320715", orders: 79, averageOrderValue: "42034" },
  previous: { from: "2026-11-01", to: "2026-11-04", sales: "2724745", orders: 58, averageOrderValue: "46978" },
  difference: "595970",
  growthPct: 21.87,
  dayCount: 4,
  previousDayCount: 4,
  includesToday: false,
  today: { date: "2026-12-05", sales: "0", orders: 0 },
};

describe("main Sales Growth KPI", () => {
  it("shows both periods' sales, the amount increased and the growth for the same dates", () => {
    const html = renderToStaticMarkup(<SalesGrowthKpi v={up} />);
    expect(html).toContain("+21.87%");
    expect(html).toContain("Sales increased vs the same dates last month");
    expect(html).toContain("1–4 Dec 2026 vs 1–4 Nov 2026 (same 4 days)");
    expect(html).toContain("₹27,24,745");
    expect(html).toContain("₹33,20,715");
    expect(html).toContain("Increase");
    expect(html).toContain("+₹5,95,970");
    expect(html).toContain("avg ₹46,978");
    expect(html).toContain("avg ₹42,034");
    expect(html).toContain("No sales synced for today yet");
  });

  it("says when the period runs to today, a day still in progress", () => {
    const html = renderToStaticMarkup(
      <SalesGrowthKpi
        v={{ ...up, current: { ...up.current, to: "2026-12-05" }, previous: { ...up.previous, to: "2026-11-05" }, dayCount: 5, previousDayCount: 5, includesToday: true, today: { date: "2026-12-05", sales: "20000", orders: 1 } }}
      />,
    );
    expect(html).toContain("1–5 Dec 2026 vs 1–5 Nov 2026 (same 5 days)");
    expect(html).toContain("Includes today so far (₹20,000, 1 order)");
  });

  it("says plainly when sales fell", () => {
    const html = renderToStaticMarkup(<SalesGrowthKpi v={{ ...up, difference: "-100000", growthPct: -3.67 }} />);
    expect(html).toContain("-3.67%");
    expect(html).toContain("Sales decreased vs the same dates last month");
    expect(html).toContain("Decrease");
    expect(html).toContain("−₹1,00,000");
  });

  it("gives no percentage when last month had no sales on those dates", () => {
    const html = renderToStaticMarkup(
      <SalesGrowthKpi v={{ ...up, previous: { ...up.previous, sales: "0", orders: 0, averageOrderValue: null }, difference: "3320715", growthPct: null }} />,
    );
    expect(html).toContain("Not computable");
    expect(html).toContain("no base for a percentage");
  });
});
