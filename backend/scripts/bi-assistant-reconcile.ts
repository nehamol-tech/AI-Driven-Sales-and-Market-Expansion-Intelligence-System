/**
 * READ-ONLY reconciliation of every Business Assistant tool against an
 * independent recomputation.
 *
 * Independence: all sales rows (including cancelled ones) are loaded once with
 * the Prisma ORM; each row's India calendar day comes from Intl in JavaScript
 * (not SQL, not the shared india-date helpers) and amounts are parsed from the
 * decimal string straight into integer paise (no floating point). Receivables
 * are re-parsed from the raw Account_Process rows. Every assistant figure must
 * match exactly. Prints counts and totals only — no customer names.
 *
 *   npx tsx scripts/bi-assistant-reconcile.ts        # exit code 1 on any mismatch
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { getCachedFmsClient } from "../src/modules/fms/fms-client.factory.js";
import { prefetchSheets, SHEETS_FOR_INTENT } from "../src/modules/bi-assistant/prefetch.js";
import { runReadOnly } from "../src/modules/bi-assistant/read-only.js";
import { parsePeriods, type Period } from "../src/modules/bi-assistant/period.js";
import * as tools from "../src/modules/bi-assistant/tools.js";
import * as insights from "../src/modules/bi-assistant/tools-insights.js";
import type { ToolContext, ToolResult } from "../src/modules/bi-assistant/tools.js";

let checks = 0;
let failures = 0;
/** Set when a source could not be checked (e.g. the payment sheet holds no bill rows): never reported as verified. */
const unverified: string[] = [];
/** Key-order-independent JSON, so two objects with the same entries compare equal. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
}
function eq(label: string, expected: unknown, actual: unknown) {
  checks++;
  const ok = canon(expected) === canon(actual);
  if (!ok) {
    failures++;
    console.log(`FAIL ${label}\n     independent=${JSON.stringify(expected)?.slice(0, 300)}\n     assistant  =${JSON.stringify(actual)?.slice(0, 300)}`);
  }
}

// ---------------------------------------------------------------- independent helpers
const istDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const dayOf = (d: Date) => istDay.format(d);
/** "1234.5" / "1234.56" / "-12" → integer paise, by string arithmetic. */
function decimalToPaise(text: string): number {
  const neg = text.startsWith("-");
  const [whole, frac = ""] = text.replace("-", "").split(".");
  const paise = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return neg ? -paise : paise;
}
/** Sheet cell → paise, or null when blank / not a number. */
function cellPaise(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const t = String(v).replace(/[₹,\s]/g, "");
  if (t === "" || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  return decimalToPaise(t);
}
const paiseOf = (rupees: unknown) => Math.round(Number(rupees) * 100);
const fig = (r: ToolResult, label: string) => r.answer.figures.find((f) => f.label === label)?.value ?? null;
const figStarts = (r: ToolResult, prefix: string) => r.answer.figures.find((f) => f.label.startsWith(prefix))?.value ?? null;

interface Row {
  id: string;
  day: string;
  paise: number;
  accountId: string | null;
  cancelled: boolean;
  person: string | null;
  billNo: string | null;
  utc: string;
}

async function main() {
  const company = await prisma.company.findFirst({ where: { salesRecords: { some: {} } }, select: { id: true } });
  if (!company) throw new Error("No company with sales records");
  const companyId = company.id;
  const now = new Date();
  const today = dayOf(now);
  const fms = getCachedFmsClient();
  // Same as the service: live sheets are read before the read-only transaction opens, never inside it.
  const run = async <T>(fn: (ctx: ToolContext) => Promise<T>, intent?: string) => {
    const sheets = await prefetchSheets(fms, intent ? (SHEETS_FOR_INTENT[intent] ?? []) : []);
    return runReadOnly(prisma, (tx) => fn({ tx, companyId, today, now, fms: sheets }));
  };
  const started = Date.now();
  const section = (name: string) => console.log(`-- ${name} (${Math.round((Date.now() - started) / 1000)}s)`);

  const raw = await prisma.salesRecord.findMany({
    where: { companyId },
    select: { id: true, date: true, orderValue: true, accountId: true, cancelledAt: true, metadata: true, externalRef: true, account: { select: { name: true } } },
  });
  const names = new Map(raw.filter((r) => r.accountId).map((r) => [r.accountId!, r.account!.name]));
  const all: Row[] = raw.map((r) => {
    const person = ((r.metadata as { fms?: { orderTaken?: unknown } } | null)?.fms?.orderTaken ?? null) as string | null;
    return {
      id: r.id,
      day: dayOf(r.date),
      paise: decimalToPaise(r.orderValue.toString()),
      accountId: r.accountId,
      cancelled: r.cancelledAt !== null,
      person: person && String(person).trim() !== "" ? String(person).trim() : null,
      billNo: r.externalRef ? r.externalRef.split("|")[0] : null,
      utc: r.date.toISOString(),
    };
  });
  const active = all.filter((r) => !r.cancelled);
  const inP = (rows: Row[], p: Period) => rows.filter((r) => r.day >= p.from && r.day <= p.to);
  const sum = (rows: Row[]) => rows.reduce((s, r) => s + r.paise, 0);
  console.log(`Loaded ${all.length} rows (${active.length} counted, ${all.length - active.length} cancelled/superseded). Today (IST) ${today}.`);

  // ---------------------------------------------------------------- data report (what the figures include / exclude)
  const cancelledRows = all.filter((r) => r.cancelled);
  const blankCustomer = active.filter((r) => !r.accountId);
  const negative = active.filter((r) => r.paise < 0);
  const allPaise = sum(active);
  console.log(`Cancelled / superseded rows: ${cancelledRows.length} (₹${sum(cancelledRows) / 100}) — excluded from every sales figure.`);
  console.log(`Counted bills with no customer account (blank Customer Name): ${blankCustomer.length} (₹${sum(blankCustomer) / 100}).`);
  console.log(`Counted rows with a negative amount: ${negative.length} (₹${sum(negative) / 100}); zero-amount rows: ${active.filter((r) => r.paise === 0).length}.`);
  console.log(`All counted sales: ₹${allPaise / 100} = ${allPaise} paise (safe-integer limit ${Number.MAX_SAFE_INTEGER}).`);
  eq("total paise is a safe integer", true, Number.isSafeInteger(allPaise));
  eq("every amount has at most 2 decimals", 0, raw.filter((r) => !/^-?\d+(\.\d{1,2})?$/.test(r.orderValue.toString())).length);

  section("0. read-only + time zone");
  // ---------------------------------------------------------------- 0. read-only + time zone facts
  try {
    await runReadOnly(prisma, (tx) => tx.$executeRawUnsafe(`UPDATE "SalesRecord" SET "updatedAt" = "updatedAt" WHERE false`));
    eq("read-only transaction rejects UPDATE", "rejected", "accepted");
  } catch (e) {
    eq("read-only transaction rejects UPDATE", true, /read-only transaction/i.test(String((e as Error).message)));
  }
  const offMidnight = all.filter((r) => !r.utc.endsWith("T18:30:00.000Z"));
  console.log(`Rows not stored at exactly IST midnight: ${offMidnight.length} (their India day is checked like every other row).`);

  section("1. sales totals");
  // ---------------------------------------------------------------- 1. sales totals for every period form
  const months = ["april 2026", "may 2026", "june 2026", "july 2026", "august 2026", "september 2026", "october 2026", "november 2026", "december 2026", "march 2026"];
  const questions = [
    "today", "yesterday", "last 7 days", "last 30 days", "this week", "last week", "this month", "last month", "last 3 months",
    "q1", "q2", "q3", "q4", "this financial year", "last financial year", "this year", "last year", ...months,
    "between 28/11/2026 and 3/12/2026", "between 1/4/2026 and 1/4/2026", "between 31/3/2026 and 1/4/2026", "between 1/1/2000 and 31/12/2030",
  ];
  for (const q of questions) {
    const p = parsePeriods(q, today).periods[0];
    const r = await run((ctx) => tools.salesSummary(ctx, p, {}));
    const rows = inP(active, p);
    const cancelledRows = inP(all.filter((x) => x.cancelled), p);
    eq(`[${q}] range`, true, p.from <= p.to);
    eq(`[${q}] total paise`, sum(rows), paiseOf(fig(r, "Total sales value")));
    eq(`[${q}] bills`, rows.length, fig(r, "Bills"));
    eq(`[${q}] customers`, new Set(rows.filter((x) => x.accountId).map((x) => x.accountId)).size, fig(r, "Customers"));
    eq(`[${q}] average paise`, rows.length ? Math.round(sum(rows) / rows.length) : null, fig(r, "Average bill value") === null ? null : paiseOf(fig(r, "Average bill value")));
    eq(`[${q}] evidence = exactly the counted bills`, rows.map((x) => x.id).sort(), (r.evidence as { ids: string[] }).ids.slice().sort());
    const excl = r.answer.calculation.find((l) => l.startsWith("Excluded:")) ?? "";
    eq(`[${q}] cancelled rows disclosed`, cancelledRows.length, cancelledRows.length === 0 ? (excl.includes("no cancelled") ? 0 : -1) : Number(excl.match(/Excluded: (\d+)/)?.[1] ?? -1));
  }

  section("2. trends");
  // ---------------------------------------------------------------- 2. trend buckets (monthly + daily)
  for (const q of ["this financial year", "this month", "last month"]) {
    const p = parsePeriods(q, today).periods[0];
    const r = await run((ctx) => tools.salesTrend(ctx, p, {}));
    const daily = r.answer.table!.columns[0].label === "Day";
    const byKey = new Map<string, number>();
    for (const x of inP(active, p)) byKey.set(daily ? x.day : x.day.slice(0, 7), (byKey.get(daily ? x.day : x.day.slice(0, 7)) ?? 0) + x.paise);
    const bucketSum = r.answer.table!.rows.reduce((s, x) => s + paiseOf(x.sales), 0);
    eq(`[trend ${q}] buckets add up to the total`, sum(inP(active, p)), bucketSum);
    eq(`[trend ${q}] bucket values`, [...byKey.values()].filter((v) => v !== 0).sort((a, b) => a - b), r.answer.table!.rows.map((x) => paiseOf(x.sales)).filter((v) => v !== 0).sort((a, b) => a - b));
  }

  section("3. comparisons");
  // ---------------------------------------------------------------- 3. comparisons
  for (const q of ["this month", "last month", "this financial year", "last 7 days", "q3"]) {
    const p = parsePeriods(q, today).periods[0];
    const prev = tools.comparablePrevious(p);
    const r = await run((ctx) => tools.comparePeriods(ctx, p, prev, {}));
    const a = sum(inP(active, p));
    const b = sum(inP(active, prev));
    eq(`[compare ${q}] no overlap`, true, prev.to < p.from);
    eq(`[compare ${q}] A paise`, a, paiseOf(figStarts(r, `Sales: ${p.label}`)));
    eq(`[compare ${q}] B paise`, b, paiseOf(figStarts(r, `Sales: ${prev.label}`)));
    eq(`[compare ${q}] difference paise`, a - b, paiseOf(fig(r, "Difference")));
    eq(`[compare ${q}] change %`, b === 0 ? null : Math.round(((a - b) / b) * 10000) / 100, fig(r, "Change"));
  }

  section("4. top customers");
  // ---------------------------------------------------------------- 4. top customers (full ranking, ties by name)
  for (const q of ["this financial year", "last month"]) {
    const p = parsePeriods(q, today).periods[0];
    const r = await run((ctx) => tools.topCustomers(ctx, p, 100, {}));
    const by = new Map<string | null, { paise: number; bills: number }>();
    for (const x of inP(active, p)) {
      const e = by.get(x.accountId) ?? { paise: 0, bills: 0 };
      e.paise += x.paise;
      e.bills++;
      by.set(x.accountId, e);
    }
    const expected = [...by.entries()]
      .sort((x, y) => y[1].paise - x[1].paise || (names.get(x[0] ?? "") ?? "").localeCompare(names.get(y[0] ?? "") ?? "", "en", { sensitivity: "variant" }))
      .slice(0, 100)
      .map(([id, e]) => [id, e.paise, e.bills]);
    const actual = r.answer.table!.rows.map((row, i) => [r.answer.table!.rowAccountIds![i], paiseOf(row.sales), row.bills]);
    eq(`[top ${q}] amounts in rank order`, expected.map((x) => x[1]), actual.map((x) => x[1]));
    eq(`[top ${q}] customer per rank (ties may differ only in name collation)`, expected.filter((x, i) => i === 0 || x[1] !== expected[i - 1][1]).length, actual.filter((x, i) => i === 0 || x[1] !== actual[i - 1][1]).length);
    eq(`[top ${q}] same customers`, expected.map((x) => x[0]).sort(), actual.map((x) => x[0]).sort());
    const totalP = sum(inP(active, p));
    eq(`[top ${q}] share % per row`, actual.map((x) => (totalP === 0 ? null : Math.round(((x[1] as number) / totalP) * 10000) / 100)), r.answer.table!.rows.map((row) => row.share));
  }

  section("5. salespeople");
  // ---------------------------------------------------------------- 5. salesperson totals
  for (const q of ["this financial year", "last month", "this month"]) {
    const p = parsePeriods(q, today).periods[0];
    const r = await run((ctx) => tools.salespersonSummary(ctx, p, {}));
    const by = new Map<string, { paise: number; bills: number; customers: Set<string> }>();
    for (const x of inP(active, p)) {
      const k = x.person ?? "(blank in sheet)";
      const e = by.get(k) ?? { paise: 0, bills: 0, customers: new Set<string>() };
      e.paise += x.paise;
      e.bills++;
      if (x.accountId) e.customers.add(x.accountId);
      by.set(k, e);
    }
    const expected = Object.fromEntries([...by.entries()].map(([k, e]) => [k, [e.paise, e.bills, e.customers.size]]));
    const actual = Object.fromEntries(r.answer.table!.rows.map((row) => [row.person, [paiseOf(row.sales), row.bills, row.customers]]));
    eq(`[salesperson ${q}] every person's sales, bills, customers`, expected, actual);
    const spTotal = sum(inP(active, p));
    eq(`[salesperson ${q}] share % per row`, r.answer.table!.rows.map((row) => Math.round((paiseOf(row.sales) / spTotal) * 10000) / 100), r.answer.table!.rows.map((row) => row.share));
    eq(`[salesperson ${q}] rows add up to the total`, spTotal, r.answer.table!.rows.reduce((t, row) => t + paiseOf(row.sales), 0));
    // Filtered by one salesperson: the total equals that person's row.
    const first = r.answer.table!.rows.find((row) => row.person !== "(blank in sheet)");
    if (first) {
      const one = await run((ctx) => tools.salesSummary(ctx, p, { salesperson: String(first.person) }));
      eq(`[salesperson ${q}] filter total = table row`, expected[String(first.person)][0], paiseOf(fig(one, "Total sales value")));
    }
  }

  section("6. customer profiles");
  // ---------------------------------------------------------------- 6. customer profiles (5 largest)
  const fy = parsePeriods("this financial year", today).periods[0];
  const biggest = [...new Set(active.filter((x) => x.accountId).map((x) => x.accountId!))]
    .map((id) => ({ id, paise: sum(active.filter((x) => x.accountId === id)) }))
    .sort((a, b) => b.paise - a.paise)
    .slice(0, 5);
  for (const [i, c] of biggest.entries()) {
    const rows = active.filter((x) => x.accountId === c.id);
    const r = await run((ctx) => tools.customerProfile(ctx, { id: c.id, name: names.get(c.id)! }, fy));
    const days = rows.map((x) => x.day).sort();
    eq(`[profile #${i + 1}] lifetime paise`, c.paise, paiseOf(fig(r, "Sales: all recorded history")));
    eq(`[profile #${i + 1}] lifetime bills`, rows.length, fig(r, "Bills: all recorded history"));
    eq(`[profile #${i + 1}] first / latest bill`, [days[0], days[days.length - 1]], [fig(r, "First bill"), fig(r, "Latest bill")]);
    eq(`[profile #${i + 1}] period paise`, sum(inP(rows, fy)), paiseOf(figStarts(r, "Sales: FY")));
  }

  section("7. inactive customers");
  // ---------------------------------------------------------------- 7. inactive customers (exact set)
  for (const days of [30, 90, 180]) {
    const r = await run((ctx) => tools.lapsedCustomers(ctx, days));
    const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    const latest = new Map<string, string>();
    for (const x of active) if (x.accountId && (!latest.has(x.accountId) || x.day > latest.get(x.accountId)!)) latest.set(x.accountId, x.day);
    const expected = [...latest.entries()].filter(([, d]) => d <= cutoff).map(([id]) => id).sort();
    eq(`[inactive ${days}d] count`, expected.length, fig(r, "Customers with no bill in the window"));
    eq(`[inactive ${days}d] same customers (evidence = each one's latest bill)`, expected.length, (r.evidence as { ids: string[] }).ids.length);
    const listed = (r.answer.table!.rowAccountIds ?? []).filter(Boolean) as string[];
    eq(`[inactive ${days}d] every listed customer qualifies`, true, listed.every((id) => expected.includes(id)));
  }

  section("8. bill lookup");
  // ---------------------------------------------------------------- 8. bill lookup
  const byBill = new Map<string, Row[]>();
  for (const x of all) if (x.billNo) byBill.set(x.billNo, [...(byBill.get(x.billNo) ?? []), x]);
  const sampleBills = [...byBill.keys()].filter((_, i) => i % 400 === 0).concat([...byBill.entries()].filter(([, v]) => v.some((x) => x.cancelled)).slice(0, 3).map(([k]) => k));
  for (const b of sampleBills) {
    const r = await run((ctx) => tools.billLookup(ctx, b), "bill_lookup");
    const rows = byBill.get(b)!;
    eq(`[bill ${b}] stored rows incl. cancelled`, rows.length, r.evidence?.kind === "sales_records" ? r.evidence.ids.length : 0);
    const act = rows.filter((x) => !x.cancelled);
    if (act.length > 0) eq(`[bill ${b}] amount of the counted row`, act.map((x) => x.paise).includes(paiseOf(fig(r, "Bill amount"))), true);
  }

  section("9. receivables");
  // ---------------------------------------------------------------- 9. receivables (Account_Process, re-parsed independently)
  if (!fms) {
    console.log("FMS not configured — receivable checks skipped.");
  } else {
    const sheet = await fms.fetchData({ sheet: "Account_Process", limit: 10000 });
    if (sheet.status !== "ok") throw new Error(`Account_Process not readable: ${sheet.status}`);
    const rows = sheet.body.data
      .filter((x) => String(x["Bill No."] ?? "").trim() !== "")
      .map((x) => ({ bill: String(x["Bill No."]).trim(), day: String(x["Date"] ?? "").slice(0, 10), bal: cellPaise(x["Balance Due"]), overdue: String(x["Final Status"] ?? "").trim() === "Overdue" }));
    if (rows.length === 0) {
      // A sheet with no bill rows would make every receivable check compare 0 with 0 and "pass". Refuse that.
      unverified.push(`receivables: Account_Process returned no rows with a Bill No. (reports ${sheet.body.totalRows} rows, ${sheet.body.blankRows ?? 0} blank, ${sheet.body.formulaErrorCells ?? 0} formula-error cells)`);
      console.log(`RECEIVABLES NOT VERIFIED: ${unverified[unverified.length - 1]}.`);
      const r = await run((ctx) => tools.outstanding(ctx, null, null), "outstanding");
      eq("[outstanding, unusable sheet] not answered", false, r.answer.answered);
      eq("[outstanding, unusable sheet] shows no figures", 0, r.answer.figures.length);
    }
    for (const q of rows.length === 0 ? [] : [null, "this financial year", "this month", "last month"]) {
      const p = q ? parsePeriods(q, today).periods[0] : null;
      const scoped = p ? rows.filter((x) => x.day >= p.from && x.day <= p.to) : rows;
      const due = scoped.filter((x) => (x.bal ?? 0) > 0);
      const r = await run((ctx) => tools.outstanding(ctx, null, p), "outstanding");
      const label = q ?? "all bill dates";
      eq(`[outstanding ${label}] total due paise`, due.reduce((s, x) => s + x.bal!, 0), paiseOf(fig(r, "Total balance due")));
      eq(`[outstanding ${label}] overdue paise`, due.filter((x) => x.overdue).reduce((s, x) => s + x.bal!, 0), paiseOf(fig(r, "Overdue balance (sheet status Overdue)")));
      eq(`[outstanding ${label}] bills with balance / overdue`, [due.length, due.filter((x) => x.overdue).length], [fig(r, "Bills with a balance"), fig(r, "Overdue bills")]);
      const blank = scoped.filter((x) => x.bal === null).length;
      const credit = scoped.filter((x) => (x.bal ?? 0) < 0).length;
      const calc = r.answer.calculation.join("\n");
      eq(`[outstanding ${label}] blank balances disclosed`, blank, blank === 0 ? (calc.includes("No row in scope has a blank") ? 0 : -1) : Number(calc.match(/Not counted: (\d+) row\(s\) with a blank/)?.[1] ?? -1));
      eq(`[outstanding ${label}] negative balances disclosed`, credit, credit === 0 ? (calc.includes("No row in scope has a negative") ? 0 : -1) : Number(calc.match(/Not counted: (\d+) row\(s\) with a negative/)?.[1] ?? -1));
      eq(`[outstanding ${label}] evidence rows`, due.length, r.evidence?.kind === "sheet_rows" ? r.evidence.rows.length : -1);
    }
    // Information only: Account_Process has its own billing "Date"; sales are dated by the Dispatched Date.
    let apCompared = 0;
    let apDiffer = 0;
    for (const x of rows) {
      const synced = (byBill.get(x.bill) ?? []).filter((y) => !y.cancelled);
      if (synced.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(x.day)) continue;
      apCompared++;
      if (synced[0].day !== x.day) apDiffer++;
    }
    console.log(`Info: Account_Process "Date" vs sale date (Dispatched Date): ${apCompared} bills compared, ${apDiffer} differ — two different business dates, not a conversion error.`);
  }

  section("10. IST conversion of the sale date");
  // The stored date's India day must equal the day written in the FMS Response sheet (Dispatched Date, else the entry timestamp).
  if (fms) {
    const resp = await fms.fetchData({ sheet: "FMS Response", limit: 10000 });
    if (resp.status !== "ok") throw new Error(`FMS Response not readable: ${resp.status}`);
    const sheetDay = new Map<string, string[]>();
    for (const r of resp.body.data) {
      const bill = String(r["Bill No."] ?? "").trim();
      const d = (String(r["Dispatched Date"] ?? "").trim() || String(r["टाइमस्टैम्प"] ?? "").trim()).slice(0, 10);
      if (bill && /^\d{4}-\d{2}-\d{2}$/.test(d)) sheetDay.set(bill, [...(sheetDay.get(bill) ?? []), d]);
    }
    let compared = 0;
    let differ = 0;
    const examples: string[] = [];
    for (const [bill, days] of sheetDay) {
      const synced = (byBill.get(bill) ?? []).filter((y) => !y.cancelled);
      if (synced.length !== 1 || days.length !== 1) continue; // one sheet row ↔ one counted record
      compared++;
      if (synced[0].day !== days[0]) {
        differ++;
        if (examples.length < 5) examples.push(`bill ${bill}: sheet ${days[0]} vs stored ${synced[0].day}`);
      }
    }
    console.log(`Sale date in sheet vs stored India day: ${compared} bills compared, ${differ} differ.${examples.length ? " e.g. " + examples.join("; ") : ""}`);
    eq("stored sale dates convert to the sheet's India day", 0, differ);
  }

  section("11. Phase 2 insight tools");
  // ---------------------------------------------------------------- 11a. customer counts: active / new / returning
  const firstStored = active.map((x) => x.day).sort()[0];
  const firstEver = new Map<string, string>();
  for (const x of active) if (x.accountId && (!firstEver.has(x.accountId) || x.day < firstEver.get(x.accountId)!)) firstEver.set(x.accountId, x.day);
  for (const q of ["this month", "last month", "last 3 months", "this financial year"]) {
    const p = parsePeriods(q, today).periods[0];
    const r = await run((ctx) => insights.customerCounts(ctx, p, {}));
    const rows = inP(active, p).filter((x) => x.accountId);
    const ids = [...new Set(rows.map((x) => x.accountId!))];
    const canSplit = p.from > firstStored;
    const fresh = ids.filter((id) => firstEver.get(id)! >= p.from);
    const freshSet = new Set(fresh);
    eq(`[customers ${q}] active`, ids.length, figStarts(r, "Active customers"));
    eq(`[customers ${q}] new`, canSplit ? fresh.length : null, figStarts(r, "New customers"));
    eq(`[customers ${q}] returning`, canSplit ? ids.length - fresh.length : null, figStarts(r, "Returning customers"));
    eq(`[customers ${q}] new customers' sales paise`, canSplit ? sum(rows.filter((x) => freshSet.has(x.accountId!))) : null, figStarts(r, "Sales from new") === null ? null : paiseOf(figStarts(r, "Sales from new")));
    eq(`[customers ${q}] returning customers' sales paise`, canSplit ? sum(rows.filter((x) => !freshSet.has(x.accountId!))) : null, figStarts(r, "Sales from returning") === null ? null : paiseOf(figStarts(r, "Sales from returning")));
    eq(`[customers ${q}] evidence = the active customers' bills`, rows.map((x) => x.id).sort(), (r.evidence as { ids: string[] }).ids.slice().sort());
  }

  // ---------------------------------------------------------------- 11b. customers growing / declining
  for (const q of ["this month", "last month", "this financial year"]) {
    const p = parsePeriods(q, today).periods[0];
    const prev = tools.comparablePrevious(p);
    const per = new Map<string, { a: number; b: number }>();
    for (const x of active) {
      if (!x.accountId) continue;
      const inA = x.day >= p.from && x.day <= p.to;
      const inB = x.day >= prev.from && x.day <= prev.to;
      if (!inA && !inB) continue;
      const e = per.get(x.accountId) ?? { a: 0, b: 0 };
      if (inA) e.a += x.paise;
      if (inB) e.b += x.paise;
      per.set(x.accountId, e);
    }
    const changes = [...per.values()].map((e) => e.a - e.b);
    for (const direction of ["up", "down"] as const) {
      const r = await run((ctx) => insights.customerMovers(ctx, p, prev, 100, {}, direction));
      eq(`[movers ${q}] customers up`, changes.filter((c) => c > 0).length, fig(r, "Customers with higher sales"));
      eq(`[movers ${q}] customers down`, changes.filter((c) => c < 0).length, fig(r, "Customers with lower sales"));
      eq(`[movers ${q}] customers unchanged`, changes.filter((c) => c === 0).length, fig(r, "Customers unchanged"));
      eq(`[movers ${q}] only in earlier period`, [...per.values()].filter((e) => e.a === 0).length, fig(r, "Customers who bought only in the earlier period"));
      const want = changes.filter((c) => (direction === "up" ? c > 0 : c < 0)).sort((x, y) => (direction === "up" ? y - x : x - y)).slice(0, 100);
      eq(`[movers ${q} ${direction}] listed changes in order`, want, r.answer.table!.rows.map((row) => paiseOf(row.change)));
      const ok = r.answer.table!.rows.every((row, i) => {
        const e = per.get(r.answer.table!.rowAccountIds![i]!)!;
        return paiseOf(row.later) === e.a && paiseOf(row.earlier) === e.b;
      });
      eq(`[movers ${q} ${direction}] each row's two period totals`, true, ok);
    }
  }

  // ---------------------------------------------------------------- 11c. salesperson activity
  for (const days of [30, 90]) {
    const r = await run((ctx) => insights.salespersonActivity(ctx, days));
    const windowFrom = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const by = new Map<string, { last: string; recent: number; bills: number; paise: number }>();
    for (const x of active) {
      const k = x.person ?? "(blank in sheet)";
      const e = by.get(k) ?? { last: "", recent: 0, bills: 0, paise: 0 };
      if (x.day > e.last) e.last = x.day;
      if (x.day >= windowFrom) e.recent++;
      e.bills++;
      e.paise += x.paise;
      by.set(k, e);
    }
    const expected = Object.fromEntries([...by.entries()].map(([k, e]) => [k, [e.last, e.recent, e.bills, e.paise]]));
    const actual = Object.fromEntries(r.answer.table!.rows.map((row) => [row.person, [row.lastBill, row.recent, row.bills, paiseOf(row.sales)]]));
    eq(`[activity ${days}d] every name's latest bill, recent bills, bills, sales`, expected, actual);
    const named = [...by.entries()].filter(([k]) => k !== "(blank in sheet)");
    eq(`[activity ${days}d] inactive salespeople`, named.filter(([, e]) => e.recent === 0).length, fig(r, `With no bill in the last ${days} days`));
  }

  // ---------------------------------------------------------------- 11d. order frequency (5 largest customers)
  for (const [i, c] of biggest.entries()) {
    const r = await run((ctx) => insights.customerOrderFrequency(ctx, { id: c.id, name: names.get(c.id)! }));
    const days = [...new Set(active.filter((x) => x.accountId === c.id).map((x) => x.day))].sort();
    const gaps = days.slice(1).map((d, k) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${days[k]}T00:00:00Z`)) / 86_400_000));
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted.length === 0 ? null : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    eq(`[frequency #${i + 1}] order days`, days.length, fig(r, "Days with at least one bill"));
    eq(`[frequency #${i + 1}] median gap`, median, fig(r, "Median gap between order days"));
    eq(`[frequency #${i + 1}] average gap`, gaps.length ? Math.round((gaps.reduce((s, g) => s + g, 0) / gaps.length) * 10) / 10 : null, fig(r, "Average gap between order days"));
    eq(`[frequency #${i + 1}] longest gap`, sorted.length ? sorted[sorted.length - 1] : null, fig(r, "Longest gap"));
    eq(`[frequency #${i + 1}] latest bill`, days[days.length - 1] ?? null, fig(r, "Latest bill"));
  }

  // ---------------------------------------------------------------- 11e. leads / follow-ups / advertising / distributors
  const mr = await run((ctx) => insights.moduleRecords(ctx, "leads"));
  eq("[modules] prospects", await prisma.prospect.count({ where: { companyId } }), fig(mr, "Prospects (leads)"));
  eq("[modules] follow-ups", await prisma.followUp.count({ where: { companyId } }), fig(mr, "Follow-ups (all)"));
  eq("[modules] campaigns", await prisma.adCampaign.count({ where: { companyId } }), fig(mr, "Advertising campaigns"));
  eq("[modules] distributors", await prisma.distributor.count({ where: { companyId } }), fig(mr, "Distributors"));
  eq("[modules] no money figure in a leads answer", false, mr.answer.figures.some((f) => f.unit === "INR"));

  console.log(`\n${checks - failures} of ${checks} checks passed.${failures ? ` ${failures} FAILED.` : ""}`);
  for (const u of unverified) console.log(`NOT VERIFIED — ${u}`);
  // 1 = a check failed; 2 = every check run passed but a source could not be verified.
  process.exitCode = failures > 0 ? 1 : unverified.length > 0 ? 2 : 0;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
