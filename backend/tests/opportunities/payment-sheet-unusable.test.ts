import { afterEach, describe, expect, it, vi } from "vitest";
import type { FmsRawRow } from "@ai-sales/shared";
import type { FetchFmsDataParams, FetchFmsDataResult, FmsApiSuccessBody, FmsClient } from "../../src/modules/fms/fms.client.js";
import { isSheetErrorValue, parseFmsApiResponse, screenRows } from "../../src/modules/fms/fms.client.js";
import { FmsPagedApiClient } from "../../src/modules/fms/fms-paged.client.js";
import { assessPaymentSheet, getOverdueAccounts, loadOverdue } from "../../src/modules/opportunities/overdue.service.js";
import { FMS_SHEET_UNUSABLE_PUBLIC, sendFmsReadFailure } from "../../src/lib/public-errors.js";

/*
 * An Account_Process sheet that answers but holds no bill rows (blank rows,
 * formula errors such as #VALUE!) must read as UNAVAILABLE — never as
 * "nothing outstanding". A sheet with genuinely no data rows is a valid empty
 * result. Synthetic values only.
 */

const HEADERS = ["Date", "Bill No.", "Customer Name", "Bill Amount", "Due Days", "Days O/S", "Payment Received", "Balance Due", "Total Payment", "Last Follow-up Date", "Last Follow-up Stage", "Follow-up Mode", "Customer Caption", "Final Status", "Date Recd"];
const blankRow = (): Record<string, unknown> => Object.fromEntries(HEADERS.map((h) => [h, ""]));
const brokenRow = (): Record<string, unknown> => ({ ...blankRow(), Date: "--", "Days O/S": "#VALUE!" });
const billRow = (n: number, balance: number): Record<string, unknown> => ({
  ...blankRow(),
  Date: "2026-10-01 10:00:00",
  "Bill No.": n,
  "Customer Name": "Alpha Stores",
  "Bill Amount": balance + 100,
  "Balance Due": balance,
  "Days O/S": "2026-10-20 10:00:00",
  "Final Status": "Overdue",
});

const body = (data: Record<string, unknown>[], extra: Partial<FmsApiSuccessBody> = {}): FmsApiSuccessBody => ({
  success: true,
  sheet: "Account_Process",
  count: data.length,
  totalRows: data.length,
  data: data as unknown as FmsRawRow[],
  ...extra,
});

function client(sheetBody: FmsApiSuccessBody): FmsClient {
  return {
    fetchData: vi.fn(async (p: FetchFmsDataParams): Promise<FetchFmsDataResult> =>
      p.sheet === "Customer_Database" ? { status: "ok", body: body([]) } : { status: "ok", fetchedAt: "2026-12-18T06:00:00.000Z", body: sheetBody },
    ),
  };
}
const prisma = () => ({ salesRecord: { findMany: vi.fn(async () => []) }, account: { findMany: vi.fn(async () => []) } });
const NOW = new Date("2026-12-18T06:00:00Z");

describe("spreadsheet error detection", () => {
  it.each(["#VALUE!", "#REF!", "#N/A", "#DIV/0!", "#NAME?", "#NUM!", "#NULL!", "#ERROR!", " #VALUE! "])("%j is a formula error", (v) => expect(isSheetErrorValue(v)).toBe(true));
  it.each(["", "Overdue", "#12", "# of bills", "2026-10-01", 5, null])("%j is not", (v) => expect(isSheetErrorValue(v)).toBe(false));

  it("screenRows counts blank rows and error cells without changing anything", () => {
    const rows = [blankRow(), brokenRow(), billRow(1, 50)] as unknown as FmsRawRow[];
    expect(screenRows(rows)).toEqual({ blankRows: 1, formulaErrorCells: 1 });
  });

  it("the legacy client keeps blank rows in data (row positions unchanged) and only counts them", () => {
    const parsed = parseFmsApiResponse({ success: true, sheet: "S", count: 3, totalRows: 3, data: [blankRow(), brokenRow(), billRow(1, 50)] });
    expect(parsed.status).toBe("ok");
    if (parsed.status === "ok") {
      expect(parsed.body.data).toHaveLength(3);
      expect(parsed.body).toMatchObject({ blankRows: 1, formulaErrorCells: 1 });
    }
  });
});

describe("paged client reports what it dropped", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("counts blank rows it leaves out and formula-error cells it returns", async () => {
    const rows = [HEADERS.map(() => ""), HEADERS.map((h) => (h === "Days O/S" ? "#VALUE!" : h === "Date" ? "--" : "")), HEADERS.map(() => "")];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true, sheet: "Account_Process", headers: HEADERS, rows, returnedRows: 3, totalRows: 8493, offset: 0, limit: 1000, hasMore: false, nextOffset: null }), { status: 200 })),
    );
    const r = await new FmsPagedApiClient("https://paged.example.test/exec").fetchData({ sheet: "Account_Process", limit: 1000 });
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.body).toMatchObject({ count: 1, totalRows: 8493, blankRows: 2, formulaErrorCells: 1 });
  });
});

describe("assessPaymentSheet", () => {
  it("a sheet with no data rows at all is a valid empty result", () => {
    expect(assessPaymentSheet(body([], { totalRows: 0 }), 0).usable).toBe(true);
  });

  it("a sheet that reports rows but has no bill rows is unusable (the 18 Dec 2026 failure shape)", () => {
    const r = assessPaymentSheet(body([brokenRow()], { totalRows: 8493, blankRows: 8492, formulaErrorCells: 1 }), 0);
    expect(r.usable).toBe(false);
    expect(r.quality).toEqual({ reportedRows: 8493, billRows: 0, blankRows: 8492, formulaErrorCells: 1 });
  });

  it("only blank rows (all dropped) is unusable too", () => {
    expect(assessPaymentSheet(body([], { totalRows: 5000, blankRows: 5000 }), 0).usable).toBe(false);
  });

  it("a healthy sheet with many blank formatted rows is usable (blank rows alone are normal)", () => {
    expect(assessPaymentSheet(body([billRow(1, 10)], { totalRows: 8493, blankRows: 8492 }), 1).usable).toBe(true);
  });
});

describe("receivables never show zero for an unusable sheet", () => {
  const broken = body([brokenRow()], { totalRows: 8493, blankRows: 8492, formulaErrorCells: 1 });

  it("loadOverdue reports sheet_unusable with the counts", async () => {
    const r = await loadOverdue(prisma() as never, client(broken), "co", NOW);
    expect(r).toMatchObject({ status: "sheet_unusable", quality: { reportedRows: 8493, billRows: 0, formulaErrorCells: 1 } });
  });

  it("the overdue list returns the failure, not an empty list", async () => {
    const r = await getOverdueAccounts(prisma() as never, client(broken), "co", new Map(), { page: 1, pageSize: 25, search: "", age: "all", sort: "amount" } as never, NOW);
    expect(r.status).toBe("sheet_unusable");
  });

  it("a genuinely empty sheet still answers (zero bills is real there)", async () => {
    const r = await loadOverdue(prisma() as never, client(body([], { totalRows: 0 })), "co", NOW);
    expect(r.status).toBe("ok");
  });

  it("a healthy sheet answers, and reports any formula errors it saw", async () => {
    const r = await loadOverdue(prisma() as never, client(body([billRow(1, 500), brokenRow()], { totalRows: 9000, blankRows: 8998, formulaErrorCells: 1 })), "co", NOW);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.quality).toMatchObject({ billRows: 1, formulaErrorCells: 1 });
  });

  it("the HTTP failure is a 502 with fixed text — counts go to the server log only", () => {
    let status = 0;
    let sent: unknown = null;
    const res = { status: (c: number) => ((status = c), { json: (b: unknown) => (sent = b) }) };
    sendFmsReadFailure(res, { status: "sheet_unusable", message: '"Account_Process" returned no rows with a Bill No. although it reports 8493 row(s)' }, "overdue");
    expect(status).toBe(502);
    expect(sent).toEqual({ error: { message: FMS_SHEET_UNUSABLE_PUBLIC } });
  });
});

describe("Business Assistant outstanding answer with an unusable sheet", () => {
  it("is unanswered, shows no figures, and says the amount is unknown — not zero", async () => {
    const { outstanding } = await import("../../src/modules/bi-assistant/tools.js");
    const broken = body([brokenRow()], { totalRows: 8493, blankRows: 8492, formulaErrorCells: 1 });
    const ctx = { tx: prisma(), fms: client(broken), companyId: "co", today: "2026-12-18", now: NOW } as never;
    const r = await outstanding(ctx, null, null);
    expect(r.answer.answered).toBe(false);
    expect(r.answer.figures).toEqual([]);
    expect(r.evidence).toBeNull();
    expect(r.answer.summary.join(" ")).toMatch(/unknown — it is not zero/);
    expect(r.answer.summary.join(" ")).toMatch(/8493 rows: 8492 blank, 1 cell\(s\) showing a formula error/);
  });
});
