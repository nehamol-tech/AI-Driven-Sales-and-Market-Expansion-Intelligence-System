import { describe, expect, it } from "vitest";
import { addDaysToKey, addMonthsToKey, daysInMonth, indiaDateKey, indiaDayStart, indiaMonthKey } from "../../src/lib/india-date.js";
import { latestSaleKey, monthToDateWindows, toMonthToDateDTO } from "../../src/modules/dashboard/month-to-date.js";
import { reconcileSheetRange } from "../../src/modules/dashboard/sales-reconciliation.js";

describe("india-date", () => {
  it("reads the India calendar day, not the UTC one", () => {
    // 1 Dec 2026 00:00 IST is still 30 Nov in UTC.
    expect(indiaDateKey(new Date("2026-11-30T18:30:00Z"))).toBe("2026-12-01");
    expect(indiaMonthKey(new Date("2026-11-30T18:30:00Z"))).toBe("2026-12");
    expect(indiaDateKey(new Date("2026-11-30T18:29:59Z"))).toBe("2026-11-30");
  });

  it("finds the instant an India day starts", () => {
    expect(indiaDayStart("2026-12-01").toISOString()).toBe("2026-11-30T18:30:00.000Z");
  });

  it("shifts days and months across boundaries", () => {
    expect(addDaysToKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonthsToKey("2026-01", -1)).toBe("2025-12");
    expect(addMonthsToKey("2026-12", 1)).toBe("2027-01");
    expect(daysInMonth("2026-02")).toBe(28);
    expect(daysInMonth("2028-02")).toBe(29);
  });
});

describe("latestSaleKey", () => {
  it("finds the India date of the latest sale, ignoring sales dated after today", () => {
    const now = new Date("2026-12-05T04:30:00Z"); // 10:00 IST, 5 Dec
    const dates = [indiaDayStart("2026-12-03"), indiaDayStart("2026-12-04"), indiaDayStart("2026-12-07")];
    expect(latestSaleKey(dates, now)).toBe("2026-12-04");
    expect(latestSaleKey([...dates, indiaDayStart("2026-12-05")], now)).toBe("2026-12-05");
    expect(latestSaleKey([], now)).toBeNull();
  });
});

describe("monthToDateWindows", () => {
  const DEC_5 = new Date("2026-12-05T04:30:00Z");

  it("on 5 Dec with a 5 Dec sale synced, compares 1–5 Dec with 1–5 Nov", () => {
    const w = monthToDateWindows(DEC_5, "2026-12-05");
    expect(w.today).toBe("2026-12-05");
    expect(w.current).toEqual({ from: "2026-12-01", to: "2026-12-05" });
    expect(w.previous).toEqual({ from: "2026-11-01", to: "2026-11-05" });
    expect(w.dayCount).toBe(5);
    expect(w.previousDayCount).toBe(5);
    expect(w.includesToday).toBe(true);
    expect(w.currentRange.gte.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(w.currentRange.lt.toISOString()).toBe("2026-12-05T18:30:00.000Z");
    expect(w.previousRange.gte.toISOString()).toBe("2026-10-31T18:30:00.000Z");
    expect(w.previousRange.lt.toISOString()).toBe("2026-11-05T18:30:00.000Z");
    expect(w.todayRange.gte.toISOString()).toBe("2026-12-04T18:30:00.000Z");
  });

  it("runs only to the latest sale on file: before any 5 Dec sale syncs, 1–4 Dec vs 1–4 Nov", () => {
    const w = monthToDateWindows(DEC_5, "2026-12-04");
    expect(w.current).toEqual({ from: "2026-12-01", to: "2026-12-04" });
    expect(w.previous).toEqual({ from: "2026-11-01", to: "2026-11-04" });
    expect(w.includesToday).toBe(false);
    expect(w.previousRange.lt.toISOString()).toBe("2026-11-04T18:30:00.000Z");
  });

  it("on 1 Jan compares 1 Jan with 1 Dec, even before any January sale", () => {
    for (const latest of [null, "2026-12-31", "2027-01-01"]) {
      const w = monthToDateWindows(new Date("2027-01-01T06:00:00Z"), latest);
      expect(w.current).toEqual({ from: "2027-01-01", to: "2027-01-01" });
      expect(w.previous).toEqual({ from: "2026-12-01", to: "2026-12-01" });
      expect(w.dayCount).toBe(1);
    }
  });

  it("with no sale yet this month, runs to today", () => {
    const w = monthToDateWindows(DEC_5, "2026-11-28");
    expect(w.current).toEqual({ from: "2026-12-01", to: "2026-12-05" });
  });

  it("never runs past today, even if a later sale date reaches it", () => {
    expect(monthToDateWindows(DEC_5, "2026-12-09").current.to).toBe("2026-12-05");
  });

  it("uses India time near midnight: 00:15 IST on 2 Dec is 2 Dec", () => {
    const w = monthToDateWindows(new Date("2026-12-01T18:45:00Z"), "2026-12-02");
    expect(w.today).toBe("2026-12-02");
    expect(w.current).toEqual({ from: "2026-12-01", to: "2026-12-02" });
    expect(w.previous).toEqual({ from: "2026-11-01", to: "2026-11-02" });
  });

  it("caps last month at its length (31 Mar: 1–31 Mar vs all of February) and says so", () => {
    const w = monthToDateWindows(new Date("2027-03-31T06:00:00Z"), "2027-03-31");
    expect(w.current).toEqual({ from: "2027-03-01", to: "2027-03-31" });
    expect(w.previous).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(w.dayCount).toBe(31);
    expect(w.previousDayCount).toBe(28);
  });
});

describe("toMonthToDateDTO", () => {
  const w = monthToDateWindows(new Date("2026-12-05T04:30:00Z"), "2026-12-04");

  it("reports both periods with order counts and average order value, the ₹ difference and growth to two decimals", () => {
    const dto = toMonthToDateDTO(w, { sales: 3320715, orders: 79 }, { sales: 2724745, orders: 58 }, { sales: 0, orders: 0 });
    expect(dto).toEqual({
      current: { from: "2026-12-01", to: "2026-12-04", sales: "3320715", orders: 79, averageOrderValue: "42034" },
      previous: { from: "2026-11-01", to: "2026-11-04", sales: "2724745", orders: 58, averageOrderValue: "46978" },
      difference: "595970",
      growthPct: 21.87,
      dayCount: 4,
      previousDayCount: 4,
      includesToday: false,
      today: { date: "2026-12-05", sales: "0", orders: 0 },
    });
  });

  it("gives a negative growth and difference when sales fell", () => {
    const dto = toMonthToDateDTO(w, { sales: 900, orders: 3 }, { sales: 1000, orders: 2 }, { sales: 0, orders: 0 });
    expect(dto.difference).toBe("-100");
    expect(dto.growthPct).toBe(-10);
  });

  it("gives no percentage or average when last month had no sales", () => {
    const dto = toMonthToDateDTO(w, { sales: 100, orders: 1 }, { sales: 0, orders: 0 }, { sales: 0, orders: 0 });
    expect(dto.growthPct).toBeNull();
    expect(dto.previous.averageOrderValue).toBeNull();
  });
});

describe("reconcileSheetRange", () => {
  const row = (billNo: string, customer: string, amount: string, dispatched: string, timestamp = `${dispatched} 10:00:00`) => ({
    "Bill No.": billNo,
    "टाइमस्टैम्प": timestamp,
    "Customer Name": customer,
    "Bill Amount": amount,
    "Dispatched Date": dispatched ? `${dispatched} 00:00:00` : "",
  });
  const range = { from: "2026-12-01", to: "2026-12-04" };

  it("matches synced rows exactly and ignores rows outside the range", () => {
    const rows = [row("1", "A", "100", "2026-12-01"), row("2", "B", "50", "2026-11-30")];
    const r = reconcileSheetRange(rows, [{ externalRef: "1|2026-12-01 10:00:00", billNo: "1", orderValue: 100 }], range, "t");
    expect(r).toMatchObject({ sheetAmountTotal: 100, sheetRows: 1, databaseTotal: 100, databaseOrders: 1, rejected: [], notYetSynced: [], amountDifferences: [], notInSheet: [] });
  });

  it("attributes each difference to a bill: rejected, not yet synced, cancelled, changed amount, removed from sheet, duplicate", () => {
    const rows = [
      row("10", "A", "24892", "", "2026-12-02 10:00:00"), // no Dispatched Date → rejected (dated by its entry time)
      row("11", "B", "300", "2026-12-03"), // valid, not in DB yet
      row("12", "CANCELLED", "", "2026-12-03"),
      row("13", "C", "500", "2026-12-04"), // DB holds a different amount
      row("14", "D", "70", "2026-12-04", "2026-12-04 09:00:00"),
      row("14", "E", "80", "2026-12-04", "2026-12-04 12:00:00"),
    ];
    const records = [
      { externalRef: "13|2026-12-04 10:00:00", billNo: "13", orderValue: 450 },
      { externalRef: "14|2026-12-04 09:00:00", billNo: "14", orderValue: 70 },
      { externalRef: "14|2026-12-04 12:00:00", billNo: "14", orderValue: 80 },
      { externalRef: "99|2026-12-01 10:00:00", billNo: "99", orderValue: 40 }, // row deleted from the sheet
    ];
    const r = reconcileSheetRange(rows, records, range, "t");
    expect(r.rejected).toEqual([{ billNo: "10", amount: 24892, reason: expect.stringContaining("Dispatched Date") }]);
    expect(r.notYetSynced).toEqual([{ billNo: "11", amount: 300 }]);
    expect(r.cancelled).toEqual(["12"]);
    expect(r.amountDifferences).toEqual([{ billNo: "13", sheet: 500, database: 450 }]);
    expect(r.notInSheet).toEqual([{ billNo: "99", amount: 40 }]);
    expect(r.duplicateBillNos).toEqual(["14"]);
    expect(r.sheetAmountTotal).toBe(24892 + 300 + 500 + 70 + 80);
  });

  it("treats a blank Customer Name as a bill to sync (the sync counts it under a placeholder), not a rejection", () => {
    const r = reconcileSheetRange([row("30", "", "24892", "2026-12-04")], [{ externalRef: "30|2026-12-04 10:00:00", billNo: "30", orderValue: 24892 }], range, "t");
    expect(r).toMatchObject({ rejected: [], notYetSynced: [], amountDifferences: [], databaseTotal: 24892, sheetAmountTotal: 24892 });
  });

  it("dates a row by its entry timestamp when it has no Dispatched Date", () => {
    const r = reconcileSheetRange([row("20", "A", "10", "", "2026-12-02 10:00:00")], [], range, "t");
    expect(r.sheetRows).toBe(1);
    expect(r.rejected[0].reason).toContain("Dispatched Date");
  });
});
