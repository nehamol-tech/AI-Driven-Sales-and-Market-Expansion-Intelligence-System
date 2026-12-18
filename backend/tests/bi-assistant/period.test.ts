import { describe, it, expect } from "vitest";
import { defaultPeriod, fyStartYear, parsePeriods } from "../../src/modules/bi-assistant/period.js";
import { comparablePrevious } from "../../src/modules/bi-assistant/tools.js";

const TODAY = "2026-12-17";
const one = (q: string) => {
  const r = parsePeriods(q, TODAY);
  expect(r.periods.length, q).toBeGreaterThan(0);
  return r.periods[0];
};

describe("parsePeriods (India calendar, FY Apr–Mar)", () => {
  it("this / last financial year", () => {
    expect(one("sales this financial year")).toMatchObject({ from: "2026-04-01", to: "2026-12-17" });
    expect(one("sales last FY")).toMatchObject({ from: "2025-04-01", to: "2026-03-31" });
    expect(one("FY 2025-26 sales")).toMatchObject({ from: "2025-04-01", to: "2026-03-31" });
    expect(one("fy 2024/2025")).toMatchObject({ from: "2024-04-01", to: "2025-03-31" });
  });

  it("never runs past today and says so", () => {
    const p = one("this month");
    expect(p).toMatchObject({ from: "2026-12-01", to: "2026-12-17" });
    expect(p.label).toContain("to date");
  });

  it("months, with and without a year", () => {
    expect(one("last month")).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(one("sales in March 2026")).toMatchObject({ from: "2026-03-01", to: "2026-03-31" });
    // A bare month that hasn't happened yet this year means last year's.
    expect(one("sales in feb")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(parsePeriods("sales for december", "2026-06-10").periods[0]).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
  });

  it("FY quarters", () => {
    expect(one("Q1")).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
    expect(one("q3")).toMatchObject({ from: "2026-10-01", to: "2026-12-17" });
    expect(one("q4 fy 2025-26")).toMatchObject({ from: "2026-01-01", to: "2026-03-31" });
  });

  it("a period that has not started keeps its real dates and says so", () => {
    const q4 = one("q4");
    expect(q4).toMatchObject({ from: "2027-01-01", to: "2027-03-31" });
    expect(q4.label).toContain("not started yet");
  });

  it("FY boundaries: 31 March belongs to the old FY, 1 April starts the new one", () => {
    expect(parsePeriods("this fy", "2027-03-31").periods[0]).toMatchObject({ from: "2026-04-01", to: "2027-03-31" });
    expect(parsePeriods("this fy", "2027-04-01").periods[0]).toMatchObject({ from: "2027-04-01", to: "2027-04-01" });
    expect(parsePeriods("last fy", "2027-04-01").periods[0]).toMatchObject({ from: "2026-04-01", to: "2027-03-31" });
    expect(parsePeriods("yesterday", "2027-04-01").periods[0]).toMatchObject({ from: "2027-03-31", to: "2027-03-31" });
  });

  it("leap years and month ends", () => {
    expect(parsePeriods("sales in feb 2028", TODAY).periods[0]).toMatchObject({ from: "2028-02-01", to: "2028-02-29" });
    expect(parsePeriods("last month", "2028-03-31").periods[0]).toMatchObject({ from: "2028-02-01", to: "2028-02-29" });
    expect(parsePeriods("last 7 days", "2026-01-03").periods[0]).toMatchObject({ from: "2025-12-28", to: "2026-01-03" });
    expect(parsePeriods("between 29/02/2027 and 01/03/2027", TODAY).explicit).toBe(false); // 2027 is not a leap year
  });

  it("relative ranges", () => {
    expect(one("today")).toMatchObject({ from: TODAY, to: TODAY });
    expect(one("yesterday")).toMatchObject({ from: "2026-12-16", to: "2026-12-16" });
    expect(one("last 7 days")).toMatchObject({ from: "2026-12-11", to: TODAY });
    expect(one("last 3 months")).toMatchObject({ from: "2026-09-01", to: "2026-11-30" });
    expect(one("this week")).toMatchObject({ from: "2026-12-14", to: TODAY }); // Monday-based
    expect(one("last week")).toMatchObject({ from: "2026-12-07", to: "2026-12-13" });
  });

  it("explicit ranges in Indian day/month order and ISO", () => {
    expect(one("between 1/12/2026 and 10/12/2026")).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
    expect(one("from 2026-11-05 to 2026-11-20")).toMatchObject({ from: "2026-11-05", to: "2026-11-20" });
    expect(one("between 1 Dec 2026 and 10 Dec 2026")).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
    expect(parsePeriods("between 31/02/2026 and 10/03/2026", TODAY).explicit).toBe(false); // invalid date → not guessed
  });

  it("two periods for a comparison, in question order", () => {
    const r = parsePeriods("compare this month with last month", TODAY);
    expect(r.periods.map((p) => p.from)).toEqual(["2026-12-01", "2026-11-01"]);
  });

  it("no period named → explicit false; default is FY to date", () => {
    expect(parsePeriods("top customers", TODAY).explicit).toBe(false);
    expect(defaultPeriod(TODAY)).toMatchObject({ from: "2026-04-01", to: TODAY });
    expect(fyStartYear("2027-03-31")).toBe(2026);
    expect(fyStartYear("2027-04-01")).toBe(2027);
  });
});

describe("comparablePrevious", () => {
  it("month to date → same days of the previous month", () => {
    expect(comparablePrevious({ from: "2026-12-01", to: "2026-12-17", label: "" })).toMatchObject({ from: "2026-11-01", to: "2026-11-17" });
  });
  it("full month → full previous month", () => {
    expect(comparablePrevious({ from: "2026-11-01", to: "2026-11-30", label: "" })).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(comparablePrevious({ from: "2026-03-01", to: "2026-03-31", label: "" })).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });
  it("31st of a month maps to the shorter previous month's end", () => {
    expect(comparablePrevious({ from: "2026-03-01", to: "2026-03-30", label: "" })).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });
  it("FY to date → previous FY, same span", () => {
    expect(comparablePrevious({ from: "2026-04-01", to: "2026-12-17", label: "" })).toMatchObject({ from: "2025-04-01", to: "2025-12-17" });
  });
  it("arbitrary range → the same number of days immediately before", () => {
    expect(comparablePrevious({ from: "2026-12-11", to: "2026-12-17", label: "" })).toMatchObject({ from: "2026-12-04", to: "2026-12-10" });
  });
});
