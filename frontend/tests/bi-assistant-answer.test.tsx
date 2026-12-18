import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BiAnswerDTO } from "@ai-sales/shared";
import { AnswerCard } from "@/components/bi-assistant/answer-card";
import { formatIndiaDay, formatValue } from "@/components/bi-assistant/format";

const answer: BiAnswerDTO = {
  intent: "sales_summary",
  method: "RULE_BASED",
  answered: true,
  title: "Sales",
  summary: ["Sales for Last month: ₹1,23,456.5 across 3 bill(s)."],
  figures: [
    { label: "Total sales value", value: 123456.5, unit: "INR" },
    { label: "Bills", value: 3, unit: "count" },
    { label: "Change", value: -40.04, unit: "percent" },
    { label: "Average bill value", value: null, unit: "INR" },
  ],
  calculation: ["Total sales value = SUM(Bill Amount) of those records."],
  dateRanges: [{ from: "2026-11-01", to: "2026-11-30", label: "Last month (1 Nov 2026 – 30 Nov 2026)" }],
  periodAssumed: true,
  sources: [{ name: "Sales records (database) — synced from the FMS Response sheet", kind: "database", syncedAt: "2026-12-17T05:02:01.678Z", syncState: "stale", syncMessage: "The last successful FMS sync was 2 hours ago — longer than expected.", detail: "" }],
  chart: null,
  table: null,
  evidence: { kind: "sales_records", total: 3, description: "Every bill included in the total" },
  notes: ["No period named — using the same period as your previous question."],
  clarification: null,
  context: { customer: null, salesperson: null },
};

describe("AnswerCard", () => {
  const html = renderToStaticMarkup(<AnswerCard messageId="m1" answer={answer} onAsk={() => {}} onOpenBill={() => {}} />);

  it("labels the answer Rule-based and never as AI", () => {
    expect(html).toContain("Rule-based");
    expect(html).not.toMatch(/\bAI[- ]generated\b|\bAI answer\b/i);
  });

  it("shows exact figures, the date range, the source with its sync time, and the evidence count", () => {
    expect(html).toContain("₹1,23,456.5");
    expect(html).toContain("-40.04%");
    expect(html).toContain("1 Nov 2026 – 30 Nov 2026");
    expect(html).toContain("period assumed");
    expect(html).toContain("synced from the FMS Response sheet");
    expect(html).toContain("17 Dec 2026");
    expect(html).toContain("IST");
    expect(html).toContain("Every bill included in the total (3)");
    expect(html).toContain("How this was calculated");
    expect(html).toContain("Stale");
    expect(html).toContain("longer than expected");
  });

  it("shows a missing figure as a dash, not zero", () => {
    expect(formatValue(null, "INR")).toBe("—");
  });
});

describe("format", () => {
  it("formats India dates and values", () => {
    expect(formatIndiaDay("2026-04-01")).toBe("1 Apr 2026");
    expect(formatValue(15286071500 / 100, "INR")).toBe("₹15,28,60,715");
    expect(formatValue(4142, "count")).toBe("4,142");
    expect(formatValue(1, "days")).toBe("1 day");
    expect(formatValue("2026-12-04", "date")).toBe("4 Dec 2026");
  });
});
