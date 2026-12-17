import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { KpiExplanationDTO } from "@ai-sales/shared";
import { ExplanationBody } from "@/components/dashboard/kpi-explanation-drawer";
import { MetricCard } from "@/components/dashboard/metric-card";

function dto(overrides: Partial<KpiExplanationDTO> = {}): KpiExplanationDTO {
  return {
    kpi: "month-to-date",
    title: "Month to date",
    generatedAt: "2026-12-04T04:30:00.000Z",
    dataAsOf: "2026-12-04T04:25:00.000Z",
    comparisonLabel: "1–4 Dec 2026 vs 1–4 Nov 2026 (same 4 days)",
    current: { label: "Sales, 1–4 Dec 2026", value: "3304785", format: "currency" },
    previous: { label: "Sales, 1–4 Nov 2026", value: "2724745", format: "currency" },
    previousUnavailableReason: null,
    changePct: 21.29,
    direction: "increased",
    calculation: { formula: "Growth = …", steps: [{ label: "Difference", value: "580040", format: "currency" }] },
    verifiedFacts: ["1–4 Dec 2026: ₹33,04,785 from 78 orders."],
    explanation: { method: "RULE_BASED", summary: "Sales are up.", possibleReasons: ["A possible reason."], recommendations: ["Do this."] },
    evidenceGaps: [],
    warnings: [],
    tables: [],
    links: [],
    dataSources: ["Sales records"],
    ...overrides,
  };
}

describe("KPI explanation body", () => {
  it("shows both periods, the change with its decimals, and verified facts apart from possible reasons", () => {
    const html = renderToStaticMarkup(<ExplanationBody dto={dto()} />);
    expect(html).toContain("Sales, 1–4 Dec 2026");
    expect(html).toContain("Sales, 1–4 Nov 2026");
    expect(html).toContain("21.29%");
    expect(html).toContain("Verified facts");
    expect(html).toContain("A possible reason.");
    expect(html).toContain("Do this.");
  });

  it("shows data warnings prominently when there are any", () => {
    const html = renderToStaticMarkup(
      <ExplanationBody dto={dto({ warnings: ["Bill No. 3952 (₹24,892) is in the FMS sheet but not in the dashboard."] })} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Check before relying on this number");
    expect(html).toContain("Bill No. 3952 (₹24,892)");
  });

  it("has no warning box when the data is complete", () => {
    expect(renderToStaticMarkup(<ExplanationBody dto={dto()} />)).not.toContain('role="alert"');
  });
});

describe("MetricCard footer", () => {
  it("renders the footer (e.g. the compared periods) under a value", () => {
    const html = renderToStaticMarkup(
      <MetricCard label="Sales growth" metric={{ status: "ok", value: -14.1 }} format={(v) => `${v}%`} footer={<p>Avg/month Oct – Nov 2026 vs Jul – Sept 2026</p>} />,
    );
    expect(html).toContain("-14.1%");
    expect(html).toContain("Avg/month Oct – Nov 2026 vs Jul – Sept 2026");
  });

  it("hides the footer when there's no value to describe", () => {
    const html = renderToStaticMarkup(
      <MetricCard label="Sales growth" metric={{ status: "insufficient_data" }} format={(v: number) => `${v}%`} footer={<p>FOOTER</p>} hint="Needs history" />,
    );
    expect(html).not.toContain("FOOTER");
    expect(html).toContain("Needs history");
  });
});
