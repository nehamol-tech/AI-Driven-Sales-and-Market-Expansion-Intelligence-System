import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DataFreshnessDTO } from "@ai-sales/shared";
import { DataFreshness } from "@/components/dashboard/data-freshness";

const base: DataFreshnessDTO = {
  saleDateBasis: "basis",
  latestSaleDate: "2026-12-16",
  lastFmsSyncAt: "2026-12-17T09:00:00.000Z",
  syncError: null,
  rowsNotSynced: 2,
  rowProblems: ["Bill No. 1: Invalid amount"],
  rowNotices: ["Bill No. 2: Customer Name is blank"],
  lastImport: null,
};
const now = Date.parse("2026-12-17T09:01:00.000Z");

describe("DataFreshness — row details by role", () => {
  it("lists row messages when they are provided (ADMIN/MANAGER)", () => {
    const html = renderToStaticMarkup(<DataFreshness freshness={base} now={now} />);
    expect(html).toContain("Bill No. 1: Invalid amount");
    expect(html).toContain("1 bill has no Customer Name");
  });

  it("shows counts and a note, not messages, when details are withheld (SALES_USER)", () => {
    const html = renderToStaticMarkup(
      <DataFreshness freshness={{ ...base, rowProblems: [], rowNotices: [], rowNoticeCount: 3, rowDetailsRestricted: true }} now={now} />,
    );
    expect(html).toContain("2 FMS sheet rows can");
    expect(html).toContain("3 bills have no Customer Name");
    expect(html).toContain("Row details are visible to managers and admins.");
    expect(html).not.toContain("Bill No.");
  });
});
