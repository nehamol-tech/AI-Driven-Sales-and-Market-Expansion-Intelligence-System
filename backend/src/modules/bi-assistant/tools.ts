/**
 * Read-only query tools for the business assistant. Each tool:
 *  - computes its figures with SQL aggregation (or from the live
 *    Account_Process sheet for receivables) — never from a model;
 *  - states the exact calculation, India-date range and sources (with sync time);
 *  - returns the ids / rows behind every figure as evidence, paged on request.
 * Sales figures use the same rule as the dashboard: every non-cancelled
 * SalesRecord (cancelledAt IS NULL), dated by its India calendar day.
 */
import { Prisma } from "@prisma/client";
import type { BiAnswerDTO, BiChartDTO, BiSourceDTO, BiTableDTO } from "@ai-sales/shared";
import { addDaysToKey, addMonthsToKey, daysInMonth, indiaDayStart, indiaDateKey } from "../../lib/india-date.js";
import type { FmsClient } from "../fms/fms.client.js";
import { getFmsSyncStatus } from "../fms/fms-auto-sync.js";
import { env } from "../../config/env.js";
import { classifySync, mergeSyncState } from "./sync-state.js";
import { resolveSyncedOrder } from "../fms/fms-fulfilment.service.js";
import { assessPaymentSheet, loadOverdue, OVERDUE_SHEET_NAME, parseAccountProcessRows, OVERDUE_FETCH_LIMIT } from "../opportunities/overdue.service.js";
import { logger } from "../../lib/logger.js";
import type { ReadOnlyTx } from "./read-only.js";
import { formatIndiaDate, rangeLabel, type Period } from "./period.js";

export type StoredEvidence =
  | { kind: "sales_records"; ids: string[] }
  | { kind: "sheet_rows"; columns: NonNullable<BiTableDTO["columns"]>; rows: Record<string, string | number | null>[] };

export interface ToolContext {
  tx: ReadOnlyTx;
  companyId: string;
  today: string;
  now: Date;
  fms: FmsClient | null;
}

export type ToolAnswer = Omit<BiAnswerDTO, "method" | "periodAssumed" | "context">;
export interface ToolResult {
  answer: ToolAnswer;
  evidence: StoredEvidence | null;
}

export interface SalesFilters {
  accountId?: string | null;
  accountName?: string | null;
  salesperson?: string | null;
}

export const MAX_EVIDENCE_IDS = 50_000;

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
export const formatINR = (n: number) => inr.format(n);
export const round2 = (n: number) => Math.round(n * 100) / 100;
/** Integer paise (as text from SQL, or a number) → rupees for display. */
export const rupees = (paise: string | number) => Number(paise) / 100;
/** Sheet date cells arrive as "YYYY-MM-DD HH:MM:SS"; the India calendar day is the first 10 characters. */
export const day = (v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : v);

export function emptyAnswer(intent: string, title: string): ToolAnswer {
  return { intent, answered: true, title, summary: [], figures: [], calculation: [], dateRanges: [], sources: [], chart: null, table: null, evidence: null, notes: [], clarification: null };
}

// ---------------------------------------------------------------------------
// SQL building blocks
// ---------------------------------------------------------------------------

export const LOCAL_TS = Prisma.sql`((s."date" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')`;
/** Money is aggregated as integer paise (orderValue is NUMERIC(14,2), so ×100 is exact) and only divided by 100 for display. */
export const PAISE_SUM = Prisma.sql`COALESCE(SUM(ROUND(s."orderValue" * 100)), 0)::bigint::text`;
export const ORDER_TAKEN = Prisma.sql`NULLIF(TRIM(s."metadata"->'fms'->>'orderTaken'), '')`;
const BILL_NO = Prisma.sql`COALESCE(NULLIF(split_part(s."externalRef", '|', 1), ''), s."id")`;

/**
 * "date" is a timestamp WITHOUT time zone holding UTC. A JS Date is bound as
 * timestamptz, which Postgres would convert using the session time zone —
 * so every boundary is pinned to UTC explicitly.
 */
export function utcTimestamp(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

export function bounds(p: Period) {
  return { start: indiaDayStart(p.from), end: indiaDayStart(addDaysToKey(p.to, 1)) };
}

export function salesWhere(companyId: string, p: Period | null, f: SalesFilters = {}, rows: "counted" | "cancelled" = "counted"): Prisma.Sql {
  const parts = [Prisma.sql`s."companyId" = ${companyId}`, rows === "counted" ? Prisma.sql`s."cancelledAt" IS NULL` : Prisma.sql`s."cancelledAt" IS NOT NULL`];
  if (p) {
    const { start, end } = bounds(p);
    parts.push(Prisma.sql`s."date" >= ${utcTimestamp(start)}`, Prisma.sql`s."date" < ${utcTimestamp(end)}`);
  }
  if (f.accountId) parts.push(Prisma.sql`s."accountId" = ${f.accountId}`);
  // Exact match on the trimmed sheet value — the same value the salesperson table groups by.
  if (f.salesperson) parts.push(Prisma.sql`${ORDER_TAKEN} = ${f.salesperson}`);
  return Prisma.join(parts, " AND ");
}

export function filterText(p: Period | null, f: SalesFilters): string[] {
  const lines = [
    "Rows: every sales record (bill) in the database that is not cancelled (cancelled / superseded FMS rows are excluded, exactly as on the dashboard).",
  ];
  if (p) lines.push(`Date filter: sale date — the FMS Response "Dispatched Date" (the entry date when that is blank), as an India calendar day, exactly as on the dashboard — from ${formatIndiaDate(p.from)} to ${formatIndiaDate(p.to)}, both inclusive.`);
  if (f.accountName) lines.push(`Customer filter: records linked to the customer account "${f.accountName}".`);
  if (f.salesperson) lines.push(`Salesperson filter: the sheet's "Order Taken" column equals "${f.salesperson}".`);
  return lines;
}

interface Totals {
  /** Rupees, derived from totalPaise. */
  total: number;
  totalPaise: number;
  bills: number;
  customers: number;
}

export async function salesTotals(tx: ReadOnlyTx, companyId: string, p: Period | null, f: SalesFilters = {}): Promise<Totals> {
  const rows = await tx.$queryRaw<{ total: string; bills: number; customers: number }[]>`
    SELECT ${PAISE_SUM} AS total, COUNT(*)::int AS bills, COUNT(DISTINCT s."accountId")::int AS customers
    FROM "SalesRecord" s WHERE ${salesWhere(companyId, p, f)}`;
  return { total: rupees(rows[0].total), totalPaise: Number(rows[0].total), bills: rows[0].bills, customers: rows[0].customers };
}

/**
 * What the filters left out, stated in every answer so nothing is excluded silently:
 * cancelled / superseded rows dated in the same period, and counted bills with no customer account.
 */
export async function exclusionLines(tx: ReadOnlyTx, companyId: string, p: Period | null, f: SalesFilters = {}): Promise<string[]> {
  const [cancelled, blank] = await Promise.all([
    tx.$queryRaw<{ n: number; paise: string }[]>`
      SELECT COUNT(*)::int AS n, ${PAISE_SUM} AS paise FROM "SalesRecord" s WHERE ${salesWhere(companyId, p, f, "cancelled")}`,
    tx.$queryRaw<{ n: number; paise: string }[]>`
      SELECT COUNT(*)::int AS n, ${PAISE_SUM} AS paise FROM "SalesRecord" s WHERE ${salesWhere(companyId, p, f)} AND s."accountId" IS NULL`,
  ]);
  const lines = [
    cancelled[0].n === 0
      ? "Excluded: no cancelled or superseded rows match these filters."
      : `Excluded: ${cancelled[0].n} cancelled / superseded row(s) matching these filters (${formatINR(rupees(cancelled[0].paise))}) — corrections or replacements of other bills, never counted.`,
  ];
  if (blank[0].n > 0) lines.push(`Included but not linked to a customer: ${blank[0].n} bill(s) (${formatINR(rupees(blank[0].paise))}) whose Customer Name is blank in the sheet; they count in totals but not in the customer count.`);
  lines.push("Money is added up in exact paise; only percentages are rounded (to 2 decimal places).");
  return lines;
}

export async function evidenceIds(tx: ReadOnlyTx, where: Prisma.Sql): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT s."id" FROM "SalesRecord" s WHERE ${where} ORDER BY s."date" DESC, s."externalRef" DESC NULLS LAST LIMIT ${MAX_EVIDENCE_IDS}`;
  return rows.map((r) => r.id);
}

function monthKeys(p: Period): string[] {
  const keys: string[] = [];
  for (let k = p.from.slice(0, 7); k <= p.to.slice(0, 7); k = addMonthsToKey(k, 1)) keys.push(k);
  return keys;
}

function dayKeys(p: Period): string[] {
  const keys: string[] = [];
  for (let k = p.from; k <= p.to; k = addDaysToKey(k, 1)) keys.push(k);
  return keys;
}

export function spanDays(p: Period): number {
  return Math.round((Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`)) / 86_400_000) + 1;
}

async function bucketSeries(tx: ReadOnlyTx, companyId: string, p: Period, f: SalesFilters) {
  const daily = spanDays(p) <= 45;
  const fmt = daily ? "YYYY-MM-DD" : "YYYY-MM";
  const rows = await tx.$queryRaw<{ bucket: string; total: string; bills: number }[]>`
    SELECT to_char(${LOCAL_TS}, ${fmt}) AS bucket, ${PAISE_SUM} AS total, COUNT(*)::int AS bills
    FROM "SalesRecord" s WHERE ${salesWhere(companyId, p, f)} GROUP BY 1 ORDER BY 1`;
  const byKey = new Map(rows.map((r) => [r.bucket, r]));
  const keys = daily ? dayKeys(p) : monthKeys(p);
  return {
    daily,
    points: keys.map((k) => ({ bucket: k, label: daily ? formatIndiaDate(k) : formatMonth(k), sales: rupees(byKey.get(k)?.total ?? 0), bills: byKey.get(k)?.bills ?? 0 })),
  };
}

function formatMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
}

export async function salesSource(tx: ReadOnlyTx, companyId: string, now: Date = new Date()): Promise<BiSourceDTO> {
  const [bySource, persisted] = await Promise.all([
    tx.salesRecord.groupBy({ by: ["source"], where: { companyId, cancelledAt: null }, _count: { _all: true } }),
    tx.fmsSyncState.findUnique({ where: { companyId }, select: { lastSuccessAt: true, lastDataChangeAt: true, lastFailureAt: true } }),
  ]);
  const state = mergeSyncState(getFmsSyncStatus(), persisted);
  const sync = classifySync({
    autoSyncEnabled: env.FMS_AUTO_SYNC_ENABLED,
    intervalMs: env.FMS_AUTO_SYNC_INTERVAL_MINUTES * 60_000,
    lastSuccessAt: state.lastSuccessAt,
    lastFailureAt: state.lastFailureAt,
    now,
  });
  const other = bySource.filter((b) => b.source !== "FMS_SYNC").reduce((n, b) => n + b._count._all, 0);
  return {
    name: "Sales records (database) — synced from the FMS Response sheet",
    kind: "database",
    // Only an actual successful sync time is shown; null (shown as "unknown") otherwise — never a substitute.
    syncedAt: state.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
    syncState: sync.state,
    syncMessage: sync.message,
    detail:
      (state.lastDataChangeAt ? `Last sync that changed stored sales: ${state.lastDataChangeAt.toISOString()}.` : "No sync that changed stored sales has been recorded yet.") +
      (other > 0 ? ` Also includes ${other} manually entered / CSV-imported record(s).` : ""),
  };
}

export function liveSheetSource(name: string, fetchedAt: string | null | undefined, detail: string): BiSourceDTO {
  return {
    name,
    kind: "sheet",
    syncedAt: fetchedAt ?? null,
    syncState: "live",
    syncMessage: fetchedAt ? "Read from the FMS sheet for this answer (the server may reuse a read from the last few minutes)." : "Read from the FMS sheet for this answer; the exact read time is not available.",
    detail,
  };
}

export function pct(part: number, whole: number): number | null {
  return whole === 0 ? null : round2((part / whole) * 100);
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export async function salesSummary(ctx: ToolContext, p: Period, f: SalesFilters): Promise<ToolResult> {
  const where = salesWhere(ctx.companyId, p, f);
  const [t, series, ids, source, excluded] = await Promise.all([
    salesTotals(ctx.tx, ctx.companyId, p, f),
    bucketSeries(ctx.tx, ctx.companyId, p, f),
    evidenceIds(ctx.tx, where),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    exclusionLines(ctx.tx, ctx.companyId, p, f),
  ]);
  const who = f.accountName ? ` for ${f.accountName}` : f.salesperson ? ` taken by ${f.salesperson}` : "";
  const a = emptyAnswer("sales_summary", `Sales${who}`);
  a.dateRanges = [p];
  a.figures = [
    { label: "Total sales value", value: t.total, unit: "INR" },
    { label: "Bills", value: t.bills, unit: "count" },
    { label: "Customers", value: t.customers, unit: "count" },
    { label: "Average bill value", value: t.bills ? Math.round(t.totalPaise / t.bills) / 100 : null, unit: "INR" },
  ];
  a.summary =
    t.bills === 0
      ? [`No sales records${who} were found for ${p.label}.`]
      : [`Sales${who} for ${p.label}: ${formatINR(t.total)} across ${t.bills} bill(s) from ${t.customers} customer(s).`];
  a.calculation = [
    ...filterText(p, f),
    "Total sales value = SUM(Bill Amount) of those records.",
    "Bills = number of records; Customers = number of distinct customer accounts.",
    "Average bill value = Total sales value ÷ Bills (rounded to the paisa).",
    ...excluded,
  ];
  a.sources = [source];
  if (t.bills > 0) a.chart = seriesChart(series);
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill included in the total" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

function seriesChart(series: Awaited<ReturnType<typeof bucketSeries>>): BiChartDTO {
  return {
    type: series.daily ? "bar" : "line",
    xKey: "label",
    series: [{ key: "sales", label: "Sales (₹)", unit: "INR" }],
    data: series.points.map((pt) => ({ label: pt.label, sales: pt.sales, bills: pt.bills })),
  };
}

export async function salesTrend(ctx: ToolContext, p: Period, f: SalesFilters): Promise<ToolResult> {
  const [series, t, ids, source, excluded] = await Promise.all([
    bucketSeries(ctx.tx, ctx.companyId, p, f),
    salesTotals(ctx.tx, ctx.companyId, p, f),
    evidenceIds(ctx.tx, salesWhere(ctx.companyId, p, f)),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    exclusionLines(ctx.tx, ctx.companyId, p, f),
  ]);
  const who = f.accountName ? ` — ${f.accountName}` : f.salesperson ? ` — ${f.salesperson}` : "";
  const a = emptyAnswer("sales_trend", `${series.daily ? "Daily" : "Monthly"} sales trend${who}`);
  a.dateRanges = [p];
  a.figures = [
    { label: "Total sales value", value: t.total, unit: "INR" },
    { label: "Bills", value: t.bills, unit: "count" },
  ];
  const nonZero = series.points.filter((x) => x.bills > 0);
  if (nonZero.length > 0) {
    const best = nonZero.reduce((m, x) => (x.sales > m.sales ? x : m));
    const worst = nonZero.reduce((m, x) => (x.sales < m.sales ? x : m));
    a.figures.push({ label: `Highest ${series.daily ? "day" : "month"}`, value: `${best.label}: ${formatINR(best.sales)}`, unit: "text" });
    a.figures.push({ label: `Lowest ${series.daily ? "day" : "month"} with sales`, value: `${worst.label}: ${formatINR(worst.sales)}`, unit: "text" });
    a.summary = [`${formatINR(t.total)} over ${p.label}; highest ${series.daily ? "day" : "month"} was ${best.label} (${formatINR(best.sales)}).`];
  } else {
    a.summary = [`No sales records${who} were found for ${p.label}.`];
  }
  a.calculation = [...filterText(p, f), `Grouped by ${series.daily ? "India calendar day" : "India calendar month"}; each point = SUM(Bill Amount) of that ${series.daily ? "day" : "month"}'s bills. Periods with no bills show ₹0.`, ...excluded];
  a.sources = [source];
  a.chart = seriesChart(series);
  a.table = {
    columns: [
      { key: "label", label: series.daily ? "Day" : "Month", unit: "text" },
      { key: "sales", label: "Sales", unit: "INR" },
      { key: "bills", label: "Bills", unit: "count" },
    ],
    rows: series.points.map((x) => ({ label: x.label, sales: x.sales, bills: x.bills })),
  };
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill included in the trend" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

export async function topCustomers(ctx: ToolContext, p: Period, n: number, f: SalesFilters): Promise<ToolResult> {
  const where = salesWhere(ctx.companyId, p, f);
  const [rows, t, source] = await Promise.all([
    ctx.tx.$queryRaw<{ accountId: string | null; name: string | null; total: string; bills: number; last: Date }[]>`
      SELECT s."accountId", a."name", ${PAISE_SUM} AS total, COUNT(*)::int AS bills, MAX(s."date") AS last
      FROM "SalesRecord" s LEFT JOIN "Account" a ON a."id" = s."accountId"
      WHERE ${where} GROUP BY s."accountId", a."name" ORDER BY SUM(s."orderValue") DESC, a."name" ASC LIMIT ${n}`,
    salesTotals(ctx.tx, ctx.companyId, p, f),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const excluded = await exclusionLines(ctx.tx, ctx.companyId, p, f);
  const accountIds = rows.map((r) => r.accountId).filter((x): x is string => !!x);
  const ids = accountIds.length
    ? await evidenceIds(ctx.tx, Prisma.sql`${where} AND s."accountId" IN (${Prisma.join(accountIds)})`)
    : [];
  const topPaise = rows.reduce((s, r) => s + Number(r.total), 0);
  const topTotal = rupees(topPaise);
  const a = emptyAnswer("top_customers", `Top ${n} customers by sales${f.salesperson ? ` — ${f.salesperson}` : ""}`);
  a.dateRanges = [p];
  a.figures = [
    { label: `Top ${rows.length} customers' sales`, value: topTotal, unit: "INR" },
    { label: "All customers' sales", value: t.total, unit: "INR" },
    { label: `Share of top ${rows.length}`, value: pct(topPaise, t.totalPaise), unit: "percent" },
    { label: "Customers with sales", value: t.customers, unit: "count" },
  ];
  a.summary =
    rows.length === 0
      ? [`No sales records were found for ${p.label}.`]
      : [`${rows[0].name ?? "(no customer name in the sheet)"} is the largest customer for ${p.label} with ${formatINR(rupees(rows[0].total))}.`, `The top ${rows.length} account for ${pct(topPaise, t.totalPaise) ?? 0}% of ${formatINR(t.total)}.`];
  a.calculation = [...filterText(p, f), "Records grouped by customer account; each customer's sales = SUM(Bill Amount). Sorted highest first.", "Share = customer's sales ÷ all customers' sales in the same period × 100.", "Ties in sales are ordered by customer name.", ...excluded];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "rank", label: "#", unit: "count" },
      { key: "customer", label: "Customer", unit: "text" },
      { key: "sales", label: "Sales", unit: "INR" },
      { key: "share", label: "Share", unit: "percent" },
      { key: "bills", label: "Bills", unit: "count" },
      { key: "lastOrder", label: "Last bill in period", unit: "date" },
    ],
    rows: rows.map((r, i) => ({ rank: i + 1, customer: r.name ?? "(no customer name in the sheet)", sales: rupees(r.total), share: pct(Number(r.total), t.totalPaise), bills: r.bills, lastOrder: indiaDateKey(r.last) })),
    rowAccountIds: rows.map((r) => r.accountId),
  };
  if (rows.length > 0) {
    a.chart = { type: "bar", xKey: "customer", series: [{ key: "sales", label: "Sales (₹)", unit: "INR" }], data: rows.slice(0, 10).map((r) => ({ customer: r.name ?? "(blank)", sales: rupees(r.total) })) };
  }
  if (rows.some((r) => !r.accountId)) a.notes.push("One row groups bills whose Customer Name is blank in the sheet; they cannot be linked to a customer.");
  a.evidence = { kind: "sales_records", total: ids.length, description: `Every bill of the top ${rows.length} customers in the period` };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

/** The comparable earlier period: same calendar span one period back (month → previous month's same days; FY → previous FY). */
export function comparablePrevious(p: Period): Period {
  const fromDay = Number(p.from.slice(8, 10));
  if (fromDay === 1) {
    const spanMonths = monthKeys(p).length;
    // A financial-year-to-date range (starts 1 April, longer than a quarter) compares with the same span of the previous FY.
    const months = p.from.slice(5) === "04-01" && spanMonths > 3 ? 12 : spanMonths;
    const prevStartMonth = addMonthsToKey(p.from.slice(0, 7), -months);
    const prevFrom = `${prevStartMonth}-01`;
    const lastMonth = addMonthsToKey(prevStartMonth, spanMonths - 1);
    const monthEnd = `${lastMonth}-${String(daysInMonth(lastMonth)).padStart(2, "0")}`;
    const sameSpan = addDaysToKey(prevFrom, spanDays(p) - 1);
    // A full calendar range maps to the full earlier range; a to-date range maps to the same number of days.
    const fullRange = p.to === `${p.to.slice(0, 7)}-${String(daysInMonth(p.to.slice(0, 7))).padStart(2, "0")}`;
    const prevTo = fullRange ? monthEnd : sameSpan < monthEnd ? sameSpan : monthEnd;
    return { from: prevFrom, to: prevTo, label: `Comparable earlier period (${rangeLabel(prevFrom, prevTo)})` };
  }
  const to = addDaysToKey(p.from, -1);
  const from = addDaysToKey(to, -(spanDays(p) - 1));
  return { from, to, label: `Previous ${spanDays(p)} days (${rangeLabel(from, to)})` };
}

export async function comparePeriods(ctx: ToolContext, current: Period, previous: Period, f: SalesFilters): Promise<ToolResult> {
  const [exA, exB] = await Promise.all([exclusionLines(ctx.tx, ctx.companyId, current, f), exclusionLines(ctx.tx, ctx.companyId, previous, f)]);
  const [c, pv, idsC, idsP, source] = await Promise.all([
    salesTotals(ctx.tx, ctx.companyId, current, f),
    salesTotals(ctx.tx, ctx.companyId, previous, f),
    evidenceIds(ctx.tx, salesWhere(ctx.companyId, current, f)),
    evidenceIds(ctx.tx, salesWhere(ctx.companyId, previous, f)),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const who = f.accountName ? ` — ${f.accountName}` : f.salesperson ? ` — ${f.salesperson}` : "";
  const diffPaise = c.totalPaise - pv.totalPaise;
  const diff = rupees(diffPaise);
  const change = pct(diffPaise, pv.totalPaise);
  const a = emptyAnswer("compare_periods", `Sales comparison${who}`);
  a.dateRanges = [current, previous];
  a.figures = [
    { label: `Sales: ${current.label}`, value: c.total, unit: "INR" },
    { label: `Sales: ${previous.label}`, value: pv.total, unit: "INR" },
    { label: "Difference", value: diff, unit: "INR" },
    { label: "Change", value: change, unit: "percent" },
    { label: `Bills: ${current.label}`, value: c.bills, unit: "count" },
    { label: `Bills: ${previous.label}`, value: pv.bills, unit: "count" },
  ];
  a.summary = [
    change === null
      ? `Sales${who} were ${formatINR(c.total)} in ${current.label}; the earlier period had no sales, so a percentage change cannot be calculated.`
      : `Sales${who} were ${formatINR(c.total)} in ${current.label} vs ${formatINR(pv.total)} in ${previous.label} — ${diff >= 0 ? "up" : "down"} ${formatINR(Math.abs(diff))} (${change >= 0 ? "+" : ""}${change}%).`,
  ];
  a.calculation = [
    ...filterText(null, f),
    `Period A: ${current.label}. Period B: ${previous.label}. Each total = SUM(Bill Amount) of the non-cancelled bills dated in that period.`,
    "Difference = A − B. Change = (A − B) ÷ B × 100 (not calculable when B is ₹0).",
    ...exA.slice(0, -1).map((l) => `Period A — ${l}`),
    ...exB.slice(0, -1).map((l) => `Period B — ${l}`),
    exA[exA.length - 1],
  ];
  a.sources = [source];
  a.chart = { type: "bar", xKey: "period", series: [{ key: "sales", label: "Sales (₹)", unit: "INR" }], data: [{ period: previous.label, sales: pv.total }, { period: current.label, sales: c.total }] };
  const ids = [...idsC, ...idsP];
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill in both periods (newer period first)" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

export async function customerProfile(ctx: ToolContext, account: { id: string; name: string }, p: Period): Promise<ToolResult> {
  const f: SalesFilters = { accountId: account.id, accountName: account.name };
  const last12: Period = { from: `${addMonthsToKey(ctx.today.slice(0, 7), -11)}-01`, to: ctx.today, label: `Last 12 months (${rangeLabel(`${addMonthsToKey(ctx.today.slice(0, 7), -11)}-01`, ctx.today)})` };
  const [life, inPeriod, firstLast, people, series, ids, source] = await Promise.all([
    salesTotals(ctx.tx, ctx.companyId, null, f),
    salesTotals(ctx.tx, ctx.companyId, p, f),
    ctx.tx.$queryRaw<{ first: Date | null; last: Date | null }[]>`SELECT MIN(s."date") AS first, MAX(s."date") AS last FROM "SalesRecord" s WHERE ${salesWhere(ctx.companyId, null, f)}`,
    ctx.tx.$queryRaw<{ person: string | null; bills: number }[]>`
      SELECT ${ORDER_TAKEN} AS person, COUNT(*)::int AS bills FROM "SalesRecord" s WHERE ${salesWhere(ctx.companyId, null, f)} GROUP BY 1 ORDER BY 2 DESC LIMIT 3`,
    bucketSeries(ctx.tx, ctx.companyId, last12, f),
    evidenceIds(ctx.tx, salesWhere(ctx.companyId, p, f)),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const first = firstLast[0]?.first ? indiaDateKey(firstLast[0].first) : null;
  const last = firstLast[0]?.last ? indiaDateKey(firstLast[0].last) : null;
  const daysSince = last ? Math.round((Date.parse(`${ctx.today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000) : null;
  const a = emptyAnswer("customer_profile", `Customer: ${account.name}`);
  a.dateRanges = [p, last12];
  a.figures = [
    { label: `Sales: ${p.label}`, value: inPeriod.total, unit: "INR" },
    { label: `Bills: ${p.label}`, value: inPeriod.bills, unit: "count" },
    { label: "Sales: all recorded history", value: life.total, unit: "INR" },
    { label: "Bills: all recorded history", value: life.bills, unit: "count" },
    { label: "First bill", value: first, unit: "date" },
    { label: "Latest bill", value: last, unit: "date" },
    { label: "Days since latest bill", value: daysSince, unit: "days" },
    { label: "Average bill value (all history)", value: life.bills ? Math.round(life.totalPaise / life.bills) / 100 : null, unit: "INR" },
  ];
  if (people.length) a.figures.push({ label: "Order taken by (most bills)", value: people.map((x) => `${x.person ?? "(blank)"} — ${x.bills}`).join(", "), unit: "text" });
  a.summary =
    life.bills === 0
      ? [`${account.name} is a customer record but has no non-cancelled sales records.`]
      : [
          `${account.name}: ${formatINR(inPeriod.total)} in ${p.label} (${inPeriod.bills} bill(s)); ${formatINR(life.total)} across ${life.bills} bill(s) in all recorded history.`,
          `Latest bill: ${last ? formatIndiaDate(last) : "—"}${daysSince !== null ? ` (${daysSince} day(s) ago)` : ""}.`,
        ];
  a.calculation = [
    ...filterText(p, f),
    "All-history figures use the same filters without the date filter.",
    `Chart: monthly SUM(Bill Amount) for ${last12.label}.`,
    "Days since latest bill = today (India) − date of the latest non-cancelled bill.",
    ...(await exclusionLines(ctx.tx, ctx.companyId, p, f)),
  ];
  a.sources = [source];
  a.chart = seriesChart(series);
  a.notes.push("Ask \"outstanding for this customer\" to see the balance due from the Account_Process sheet.");
  a.evidence = { kind: "sales_records", total: ids.length, description: `Every bill of ${account.name} in ${p.label}` };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

export async function salespersonSummary(ctx: ToolContext, p: Period, f: SalesFilters): Promise<ToolResult> {
  const where = salesWhere(ctx.companyId, p, f);
  const [rows, t, ids, source] = await Promise.all([
    ctx.tx.$queryRaw<{ person: string | null; total: string; bills: number; customers: number }[]>`
      SELECT ${ORDER_TAKEN} AS person, ${PAISE_SUM} AS total, COUNT(*)::int AS bills, COUNT(DISTINCT s."accountId")::int AS customers
      FROM "SalesRecord" s WHERE ${where} GROUP BY 1 ORDER BY SUM(s."orderValue") DESC`,
    salesTotals(ctx.tx, ctx.companyId, p, f),
    evidenceIds(ctx.tx, where),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const excluded = await exclusionLines(ctx.tx, ctx.companyId, p, f);
  const a = emptyAnswer("salesperson_summary", f.salesperson ? `Sales taken by ${f.salesperson}` : "Sales by salesperson (Order Taken)");
  a.dateRanges = [p];
  a.figures = [
    { label: "Total sales value", value: t.total, unit: "INR" },
    { label: "Bills", value: t.bills, unit: "count" },
    { label: "Salespeople with bills", value: rows.filter((r) => r.person).length, unit: "count" },
  ];
  a.summary = rows.length === 0 ? [`No sales records were found for ${p.label}.`] : [`${rows[0].person ?? "(blank)"} took the highest value of orders in ${p.label}: ${formatINR(rupees(rows[0].total))} (${pct(Number(rows[0].total), t.totalPaise)}%).`];
  a.calculation = [...filterText(p, f), "Grouped by the FMS Response sheet's \"Order Taken\" column; each salesperson's sales = SUM(Bill Amount).", "Share = salesperson's sales ÷ total × 100.", "Names are grouped exactly as typed (after trimming spaces); a blank Order Taken is shown as its own row.", ...excluded];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "person", label: "Order taken by", unit: "text" },
      { key: "sales", label: "Sales", unit: "INR" },
      { key: "share", label: "Share", unit: "percent" },
      { key: "bills", label: "Bills", unit: "count" },
      { key: "customers", label: "Customers", unit: "count" },
    ],
    rows: rows.map((r) => ({ person: r.person ?? "(blank in sheet)", sales: rupees(r.total), share: pct(Number(r.total), t.totalPaise), bills: r.bills, customers: r.customers })),
  };
  if (rows.length) a.chart = { type: "bar", xKey: "person", series: [{ key: "sales", label: "Sales (₹)", unit: "INR" }], data: rows.slice(0, 15).map((r) => ({ person: r.person ?? "(blank)", sales: rupees(r.total) })) };
  a.notes.push("Names are exactly as typed in the sheet's \"Order Taken\" column. They are not yet linked to app user accounts, so salespeople cannot use this assistant until that mapping is verified.");
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill included" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

export async function lapsedCustomers(ctx: ToolContext, days: number): Promise<ToolResult> {
  const cutoff = addDaysToKey(ctx.today, -days);
  const cutoffStart = indiaDayStart(addDaysToKey(cutoff, 1));
  const [rows, source] = await Promise.all([
    ctx.tx.$queryRaw<{ accountId: string; name: string; last: Date; total: string; bills: number; lastId: string }[]>`
      SELECT s."accountId", a."name", MAX(s."date") AS last, ${PAISE_SUM} AS total, COUNT(*)::int AS bills,
             (ARRAY_AGG(s."id" ORDER BY s."date" DESC))[1] AS "lastId"
      FROM "SalesRecord" s JOIN "Account" a ON a."id" = s."accountId"
      WHERE ${salesWhere(ctx.companyId, null, {})}
      GROUP BY s."accountId", a."name"
      HAVING MAX(s."date") < ${utcTimestamp(cutoffStart)}
      ORDER BY SUM(s."orderValue") DESC`,
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const value = rupees(rows.reduce((s, r) => s + Number(r.total), 0));
  const a = emptyAnswer("lapsed_customers", `Customers with no bill in the last ${days} days`);
  a.dateRanges = [{ from: addDaysToKey(cutoff, 1), to: ctx.today, label: `Last ${days} days (${rangeLabel(addDaysToKey(cutoff, 1), ctx.today)})` }];
  a.figures = [
    { label: "Customers with no bill in the window", value: rows.length, unit: "count" },
    { label: "Their sales, all recorded history", value: value, unit: "INR" },
  ];
  a.summary = rows.length === 0 ? [`Every customer with sales history has a bill in the last ${days} days.`] : [`${rows.length} customer(s) with past sales have no bill since ${formatIndiaDate(cutoff)}. Largest by past sales: ${rows[0].name} (${formatINR(rupees(rows[0].total))}).`];
  a.calculation = [
    "Rows: non-cancelled sales records linked to a customer account.",
    `A customer is listed when its latest bill is dated on or before ${formatIndiaDate(cutoff)} (i.e. no bill in the last ${days} days up to today, ${formatIndiaDate(ctx.today)}).`,
    "Sorted by each customer's total sales across all recorded history.",
  ];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "customer", label: "Customer", unit: "text" },
      { key: "lastBill", label: "Latest bill", unit: "date" },
      { key: "daysSince", label: "Days since", unit: "days" },
      { key: "sales", label: "Sales (all history)", unit: "INR" },
      { key: "bills", label: "Bills", unit: "count" },
    ],
    rows: rows.slice(0, 100).map((r) => {
      const last = indiaDateKey(r.last);
      return { customer: r.name, lastBill: last, daysSince: Math.round((Date.parse(`${ctx.today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000), sales: rupees(r.total), bills: r.bills };
    }),
    rowAccountIds: rows.slice(0, 100).map((r) => r.accountId),
  };
  if (rows.length > 100) a.notes.push(`The table shows the first 100 of ${rows.length}; the evidence lists every customer's latest bill.`);
  a.evidence = { kind: "sales_records", total: rows.length, description: "Each listed customer's latest bill" };
  return { answer: a, evidence: { kind: "sales_records", ids: rows.map((r) => r.lastId) } };
}

const OUTSTANDING_COLUMNS: NonNullable<BiTableDTO["columns"]> = [
  { key: "billNo", label: "Bill No.", unit: "text" },
  { key: "billDate", label: "Bill date (Account_Process)", unit: "date" },
  { key: "customer", label: "Customer (sheet)", unit: "text" },
  { key: "billAmount", label: "Bill amount", unit: "INR" },
  { key: "received", label: "Payment received", unit: "INR" },
  { key: "balance", label: "Balance due", unit: "INR" },
  { key: "dueDate", label: "Due date", unit: "date" },
  { key: "status", label: "Final Status (sheet)", unit: "text" },
];

export async function outstanding(ctx: ToolContext, account: { id: string; name: string } | null, p: Period | null): Promise<ToolResult> {
  const a = emptyAnswer("outstanding", account ? `Outstanding — ${account.name}` : "Outstanding and overdue");
  if (!ctx.fms) {
    a.answered = false;
    a.summary = ["Outstanding balances come only from the FMS Account_Process sheet, and the FMS connection is not configured on this server, so this cannot be answered."];
    return { answer: a, evidence: null };
  }
  const loaded = await loadOverdue(ctx.tx, ctx.fms, ctx.companyId, ctx.now);
  if (loaded.status !== "ok") {
    a.answered = false;
    // The upstream error text can contain connection details, so it goes to the server log only.
    if (loaded.status === "upstream_error") logger.warn("Business assistant: Account_Process sheet unavailable", { error: loaded.message });
    if (loaded.status === "sheet_unusable") logger.warn("Business assistant: Account_Process sheet returned no usable rows", { detail: loaded.message, quality: loaded.quality });
    a.summary = [
      loaded.status === "layout_invalid"
        ? `The Account_Process sheet's columns are not as expected, so no outstanding figure is shown: ${loaded.problems.join("; ")}`
        : loaded.status === "sheet_unusable"
          ? `The Account_Process sheet answered but holds no bill rows right now (it reports ${loaded.quality.reportedRows} rows: ${loaded.quality.blankRows} blank, ${loaded.quality.formulaErrorCells} cell(s) showing a formula error such as #VALUE!). The outstanding amount is unknown — it is not zero — so no figure is shown.`
          : "The Account_Process sheet could not be read just now, so no outstanding figure is shown. Please try again in a few minutes.",
    ];
    return { answer: a, evidence: null };
  }
  let scoped = p ? loaded.bills.filter((b) => day(b.billDate) >= p.from && day(b.billDate) <= p.to) : loaded.bills;
  let unlinked = 0;
  if (account) {
    scoped = scoped.filter((b) => {
      const r = resolveSyncedOrder(b.billNo, b.billDate, loaded.syncedOrders);
      if (r.status !== "matched" && (b.balanceDuePaise ?? 0) > 0) unlinked++;
      return r.status === "matched" && r.ref.accountId === account.id;
    });
  }
  const bills = scoped.filter((b) => (b.balanceDuePaise ?? 0) > 0);
  // Nothing is dropped silently: rows the balance rule leaves out are counted and reported.
  const blankBalance = scoped.filter((b) => b.balanceDuePaise === null);
  const creditBalance = scoped.filter((b) => (b.balanceDuePaise ?? 0) < 0);
  bills.sort((x, y) => x.dueDate.localeCompare(y.dueDate));
  const sumPaise = (xs: typeof bills) => xs.reduce((s, b) => s + (b.balanceDuePaise ?? 0), 0);
  const sum = (xs: typeof bills) => rupees(sumPaise(xs));
  const overdue = bills.filter((b) => b.isOverdue);
  const customers = new Set(bills.map((b) => b.customerName.trim().toLowerCase())).size;
  a.dateRanges = p ? [p] : [];
  a.figures = [
    { label: "Total balance due", value: sum(bills), unit: "INR" },
    { label: "Overdue balance (sheet status Overdue)", value: sum(overdue), unit: "INR" },
    { label: "Balance not marked overdue", value: rupees(sumPaise(bills) - sumPaise(overdue)), unit: "INR" },
    { label: "Bills with a balance", value: bills.length, unit: "count" },
    { label: "Overdue bills", value: overdue.length, unit: "count" },
  ];
  if (!account) a.figures.push({ label: "Customers with a balance (sheet names)", value: customers, unit: "count" });
  a.summary = [
    bills.length === 0
      ? `No balance is due${account ? ` for ${account.name}` : ""}${p ? ` on bills dated in ${p.label}` : ""} according to the Account_Process sheet.`
      : `${formatINR(sum(bills))} is due${account ? ` from ${account.name}` : ""} across ${bills.length} bill(s); ${formatINR(sum(overdue))} of it (${overdue.length} bill(s)) is marked Overdue in the sheet (read ${formatIndiaDate(loaded.asOfDate)}).`,
  ];
  a.calculation = [
    `Read live from the Account_Process sheet (${loaded.sheetRowCount} rows), read-only.`,
    "Bills counted: rows whose \"Balance Due\" is greater than ₹0.",
    ...(p ? [`Only bills whose Account_Process "Date" is from ${formatIndiaDate(p.from)} to ${formatIndiaDate(p.to)}. That is the sheet's own billing date and can differ (usually by a day) from the Dispatched Date used for sales figures.`] : ["All bill dates (balance due is as of today, not for a period)."]),
    ...(account ? [`Customer filter: bills linked by Bill No. to synced sales records of "${account.name}".`] : []),
    `Overdue = bills whose "Final Status" in the sheet is "Overdue" (the sheet's own calculation; due date = its "Days O/S" column). Figures read on ${formatIndiaDate(loaded.asOfDate)}.`,
    "Total balance due = SUM(Balance Due); Overdue balance = SUM(Balance Due) of overdue bills. Added up in exact paise.",
    blankBalance.length === 0
      ? "No row in scope has a blank Balance Due."
      : `Not counted: ${blankBalance.length} row(s) with a blank or non-numeric Balance Due (${blankBalance.filter((b) => b.isOverdue).length} of them marked Overdue) — fix them in the sheet to include them.`,
    creditBalance.length === 0
      ? "No row in scope has a negative Balance Due."
      : `Not counted: ${creditBalance.length} row(s) with a negative Balance Due (overpayment / credit, ${formatINR(rupees(-creditBalance.reduce((s, b) => s + (b.balanceDuePaise ?? 0), 0)))}).`,
    ...(loaded.quality.formulaErrorCells > 0
      ? [`Warning: ${loaded.quality.formulaErrorCells} cell(s) in the sheet show a formula error (such as #VALUE!); rows affected may be missing from these figures.`]
      : []),
  ];
  a.sources = [liveSheetSource(`${OVERDUE_SHEET_NAME} sheet (FMS, read live)`, loaded.fetchedAt, "Balances, due dates and Final Status come straight from this sheet.")];
  if (!account) {
    const topOverdue = [...loaded.built.accounts].sort((x, y) => Number(y.overdueAmount) - Number(x.overdueAmount)).slice(0, 15);
    a.table = {
      columns: [
        { key: "customer", label: "Customer", unit: "text" },
        { key: "overdue", label: "Overdue", unit: "INR" },
        { key: "outstanding", label: "Total due", unit: "INR" },
        { key: "bills", label: "Overdue bills", unit: "count" },
      ],
      rows: topOverdue.map((acc) => ({ customer: loaded.names.get(acc.accountId) ?? acc.accountId, overdue: round2(Number(acc.overdueAmount)), outstanding: round2(Number(acc.totalOutstanding)), bills: acc.overdueBills.length })),
      rowAccountIds: topOverdue.map((acc) => acc.accountId),
    };
    if (p) a.notes.push("The customer table lists the largest overdue balances across all bill dates (same as the Overdue page).");
    a.chart = { type: "bar", xKey: "customer", series: [{ key: "overdue", label: "Overdue (₹)", unit: "INR" }], data: a.table.rows.slice(0, 10).map((r) => ({ customer: r.customer, overdue: r.overdue })) };
    if (loaded.built.unlinked.bills > 0) a.notes.push(`${loaded.built.unlinked.bills} overdue bill(s) in the sheet could not be linked to a synced sales record; they are in the totals above but not in the customer table.`);
  } else if (unlinked > 0) {
    a.notes.push(`${unlinked} bill(s) with a balance could not be linked to a synced sales record by Bill No., so they cannot be attributed to any customer here.`);
  }
  const rows = bills.map((b) => ({
    billNo: b.billNo,
    billDate: day(b.billDate),
    customer: b.customerName,
    billAmount: b.billAmountPaise === null ? null : rupees(b.billAmountPaise),
    received: b.paymentReceivedPaise === null ? null : rupees(b.paymentReceivedPaise),
    balance: rupees(b.balanceDuePaise ?? 0),
    dueDate: day(b.dueDate),
    status: b.finalStatus,
  }));
  a.evidence = { kind: "sheet_rows", total: rows.length, description: "Every Account_Process row with a balance due (as read at answer time)" };
  return { answer: a, evidence: { kind: "sheet_rows", columns: OUTSTANDING_COLUMNS, rows } };
}

export async function billLookup(ctx: ToolContext, billNo: string): Promise<ToolResult> {
  const [records, source] = await Promise.all([
    ctx.tx.salesRecord.findMany({
      where: { companyId: ctx.companyId, externalRef: { startsWith: `${billNo}|` } },
      orderBy: { date: "desc" },
      select: { id: true, date: true, customerName: true, orderValue: true, cancelledAt: true, metadata: true, account: { select: { id: true, name: true } } },
    }),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const a = emptyAnswer("bill_lookup", `Bill ${billNo}`);
  a.sources = [source];
  if (records.length === 0) {
    a.answered = false;
    a.summary = [`No sales record with Bill No. ${billNo} exists in the database.`];
    return { answer: a, evidence: null };
  }
  const active = records.filter((r) => !r.cancelledAt);
  const fms = (m: unknown) => ((m as { fms?: Record<string, unknown> } | null)?.fms ?? {}) as Record<string, unknown>;
  const main = active[0] ?? records[0];
  const meta = fms(main.metadata);
  a.figures = [
    { label: "Customer", value: main.account?.name ?? main.customerName ?? null, unit: "text" },
    { label: "Sale date (Dispatched Date)", value: indiaDateKey(main.date), unit: "date" },
    { label: "Bill amount", value: round2(Number(main.orderValue)), unit: "INR" },
    { label: "Order taken by", value: (meta.orderTaken as string) || null, unit: "text" },
    { label: "Dispatched by", value: (meta.dispatchedBy as string) || null, unit: "text" },
    { label: "Dispatched date", value: meta.dispatchedDate ? String(meta.dispatchedDate).slice(0, 10) : null, unit: "date" },
    { label: "Products & quantity (as typed)", value: (meta.productAndQty as string) || null, unit: "text" },
  ];
  a.summary = [
    active.length === 0
      ? `Bill ${billNo} exists only as cancelled / superseded row(s); it is not counted in sales.`
      : `Bill ${billNo}: ${main.account?.name ?? main.customerName}, ${formatINR(Number(main.orderValue))}, dated ${formatIndiaDate(indiaDateKey(main.date))}.`,
  ];
  if (records.length > active.length) a.notes.push(`${records.length - active.length} earlier version(s) of this bill were superseded or cancelled in the sheet and are excluded from sales totals.`);
  if (active.length > 1) a.notes.push(`${active.length} active rows share this Bill No.; each is counted separately in sales totals.`);
  a.calculation = ["Looked up sales records whose FMS reference starts with this Bill No. (including cancelled versions, which are marked)."];

  if (ctx.fms) {
    const sheet = await ctx.fms.fetchData({ sheet: OVERDUE_SHEET_NAME, limit: OVERDUE_FETCH_LIMIT });
    if (sheet.status === "ok") {
      const parsed = parseAccountProcessRows(sheet.body.data);
      const usable = parsed.ok && assessPaymentSheet(sheet.body, parsed.bills.length).usable;
      const row = parsed.ok && usable ? parsed.bills.find((b) => b.billNo === billNo) : undefined;
      if (!usable) {
        a.notes.push("The Account_Process sheet answered but holds no usable bill rows right now (blank rows or formula errors), so this bill's payment status is unknown and not shown.");
      } else if (row) {
        a.figures.push(
          { label: "Payment received (Account_Process)", value: row.paymentReceivedPaise === null ? null : rupees(row.paymentReceivedPaise), unit: "INR" },
          { label: "Balance due (Account_Process)", value: row.balanceDuePaise === null ? null : rupees(row.balanceDuePaise), unit: "INR" },
          { label: "Due date (Days O/S column)", value: day(row.dueDate), unit: "date" },
          { label: "Final Status (sheet)", value: row.finalStatus, unit: "text" },
        );
        a.sources.push(liveSheetSource(`${OVERDUE_SHEET_NAME} sheet (FMS, read live)`, sheet.fetchedAt, "Payment columns for this bill."));
      } else {
        a.notes.push("This Bill No. was not found in the Account_Process sheet, so no payment status is shown.");
      }
    } else {
      a.notes.push("The Account_Process sheet could not be read just now, so no payment status is shown.");
    }
  }
  a.evidence = { kind: "sales_records", total: records.length, description: "Every stored row for this Bill No., including cancelled versions" };
  return { answer: a, evidence: { kind: "sales_records", ids: records.map((r) => r.id) } };
}

export async function dataFreshness(ctx: ToolContext): Promise<ToolResult> {
  const [source, latest, counts, persisted] = await Promise.all([
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    ctx.tx.salesRecord.findFirst({ where: { companyId: ctx.companyId, cancelledAt: null }, orderBy: { date: "desc" }, select: { date: true } }),
    ctx.tx.salesRecord.groupBy({ by: ["source"], where: { companyId: ctx.companyId, cancelledAt: null }, _count: { _all: true } }),
    ctx.tx.fmsSyncState.findUnique({ where: { companyId: ctx.companyId }, select: { lastSuccessAt: true, lastDataChangeAt: true, lastFailureAt: true } }),
  ]);
  const status = getFmsSyncStatus();
  const state = mergeSyncState(status, persisted);
  const a = emptyAnswer("data_freshness", "Data freshness");
  a.figures = [
    { label: "Sync status", value: { fresh: "Up to date", stale: "Stale", failed: "Last attempt failed", unknown: "Unknown", live: "Live" }[source.syncState], unit: "text" },
    { label: "Last successful FMS sync", value: state.lastSuccessAt ? state.lastSuccessAt.toISOString() : null, unit: "date" },
    { label: "Last sync that changed sales", value: state.lastDataChangeAt ? state.lastDataChangeAt.toISOString() : null, unit: "date" },
    { label: "Last failed attempt", value: state.lastFailureAt ? state.lastFailureAt.toISOString() : null, unit: "date" },
    { label: "Latest bill date in the database", value: latest ? indiaDateKey(latest.date) : null, unit: "date" },
    ...counts.map((c) => ({ label: `Active records from ${c.source === "FMS_SYNC" ? "FMS sync" : c.source.toLowerCase()}`, value: c._count._all, unit: "count" as const })),
    { label: "Sheet rows not synced in the last run", value: status.rowsNotSynced, unit: "count" },
  ];
  a.summary = [source.syncMessage];
  // The failure's error text is kept in the server log only (it can contain connection details).
  if (status.rowProblems.length) a.notes.push(...status.rowProblems.slice(0, 5));
  a.calculation = [
    "Sync status comes from the server's automatic FMS sync: Up to date = last run succeeded within three sync intervals; Stale = older than that; Last attempt failed = the newest attempt failed after the last success; Unknown = no run has finished since the server started, or automatic sync is off.",
    "Latest bill date and record counts are read from the sales records table (non-cancelled rows).",
  ];
  a.sources = [source];
  return { answer: a, evidence: null };
}
