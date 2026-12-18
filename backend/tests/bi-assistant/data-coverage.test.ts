import { describe, expect, it } from "vitest";
import { buildDataCoverage, classifyPeriod, coverageLimitations, storedSalesRange } from "../../src/modules/bi-assistant/data-coverage.js";
import type { ReadOnlyTx } from "../../src/modules/bi-assistant/read-only.js";

const range = { firstDate: "2026-04-01", lastDate: "2026-12-16" };
const p = (from: string, to: string, label = `${from}..${to}`) => ({ from, to, label });

describe("classifyPeriod", () => {
  it.each([
    [p("2026-05-01", "2026-05-31"), "within"],
    [p("2026-04-01", "2026-12-16"), "within"],
    [p("2026-03-01", "2026-03-31"), "before_records"],
    [p("2025-04-01", "2026-03-31"), "before_records"],
    [p("2026-03-15", "2026-04-15"), "starts_before_records"],
    [p("2025-04-01", "2026-12-18"), "starts_before_records"],
    [p("2026-12-17", "2026-12-18"), "after_latest_record"],
    [p("2026-12-01", "2026-12-18"), "within"], // current period running past the latest sale: freshness, not coverage
  ] as const)("%j → %s", (period, expected) => {
    expect(classifyPeriod(period, range)).toBe(expected);
  });

  it("no records at all", () => {
    expect(classifyPeriod(p("2026-05-01", "2026-05-31"), { firstDate: null, lastDate: null })).toBe("no_records");
  });
});

describe("coverage limitations", () => {
  it("are empty when every period is covered", () => {
    expect(coverageLimitations(buildDataCoverage([p("2026-05-01", "2026-05-31")], range))).toEqual([]);
  });

  it("say 'no data, not zero sales' for a period before the first record, using the real first date", () => {
    const lines = coverageLimitations(buildDataCoverage([p("2025-04-01", "2026-03-31", "FY 2025-26")], range));
    expect(lines).toEqual(['Sales records in the database start on 1 Apr 2026. FY 2025-26 is entirely before that, so its figures mean "no data", not zero sales.']);
  });

  it("describe each period of a comparison separately", () => {
    const cov = buildDataCoverage([p("2026-11-01", "2026-11-30", "Nov"), p("2025-11-01", "2025-11-30", "Nov last year")], range);
    expect(cov.periods.map((x) => x.status)).toEqual(["within", "before_records"]);
    expect(coverageLimitations(cov)).toHaveLength(1);
  });

  it("point to source freshness (not invent a cause) after the latest record", () => {
    expect(coverageLimitations(buildDataCoverage([p("2026-12-17", "2026-12-18", "Yesterday and today")], range))[0]).toMatch(/latest stored sale is dated 16 Dec 2026.*sync time/);
  });
});

describe("storedSalesRange", () => {
  it("reads counted records only and converts to India dates (18:30 UTC = next India day)", async () => {
    let sql = "";
    const tx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        sql = strings.join("?");
        return [{ first: new Date("2026-03-31T18:30:00Z"), last: new Date("2026-12-15T18:30:00Z") }];
      },
    } as unknown as ReadOnlyTx;
    expect(await storedSalesRange(tx, "co")).toEqual({ firstDate: "2026-04-01", lastDate: "2026-12-16" });
    expect(sql).toMatch(/"cancelledAt" IS NULL/);
    expect(sql).toMatch(/"companyId" = \?/);
    expect(sql).not.toMatch(/INSERT|UPDATE|DELETE/i);
  });

  it("returns nulls when there are no records", async () => {
    const tx = { $queryRaw: async () => [{ first: null, last: null }] } as unknown as ReadOnlyTx;
    expect(await storedSalesRange(tx, "co")).toEqual({ firstDate: null, lastDate: null });
  });
});
