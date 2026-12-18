import type { DataFreshnessDTO, MonthToDateSalesDTO } from "@ai-sales/shared";
import { addDaysToKey, addMonthsToKey, daysInMonth, indiaDateKey, indiaDayStart } from "../../lib/india-date.js";
import { FMS_SYNC_FAILED_PUBLIC } from "../../lib/public-errors.js";

/**
 * Same-date sales growth, chosen automatically every time it is asked for, in
 * India calendar days: from the 1st of this month to the latest date that has
 * a sale on file (never past today), against the same calendar dates of last
 * month. On 5 Dec with a 5 Dec sale synced: 1–5 Dec vs 1–5 Nov; before any
 * 5 Dec sale arrives: 1–4 Dec vs 1–4 Nov. With no sale yet this month the
 * period ends today (on 1 Jan: 1 Jan vs 1 Dec).
 *
 * Both periods have the same number of days, except when last month is
 * shorter (e.g. 31 Mar: 1–31 Mar vs 1–28 Feb), which `previousDayCount` makes
 * visible. `includesToday` marks a period that ends today, a day still in
 * progress.
 */
export interface MonthToDateWindows {
  /** India calendar date of today ("YYYY-MM-DD"). */
  today: string;
  current: { from: string; to: string };
  previous: { from: string; to: string };
  dayCount: number;
  previousDayCount: number;
  includesToday: boolean;
  /** Half-open instants [start, end) for querying stored sale dates. */
  currentRange: { gte: Date; lt: Date };
  previousRange: { gte: Date; lt: Date };
  todayRange: { gte: Date; lt: Date };
}

/** The instant today (India time) ends: sales dated on or after it are future-dated and never compared. */
export function endOfIndiaToday(now: Date): Date {
  return indiaDayStart(addDaysToKey(indiaDateKey(now), 1));
}

/** India date of the latest sale dated today or earlier, or null. */
export function latestSaleKey(dates: Iterable<Date>, now: Date): string | null {
  const end = endOfIndiaToday(now).getTime();
  let latest: number | null = null;
  for (const d of dates) {
    const t = d.getTime();
    if (t < end && (latest === null || t > latest)) latest = t;
  }
  return latest === null ? null : indiaDateKey(new Date(latest));
}

/**
 * @param latestSale India date of the latest sale dated today or earlier
 *   (`latestSaleKey`); the period ends there when it falls in this month.
 */
export function monthToDateWindows(now: Date, latestSale: string | null): MonthToDateWindows {
  const today = indiaDateKey(now);
  const monthKey = today.slice(0, 7);
  const first = `${monthKey}-01`;
  const end = latestSale && latestSale >= first && latestSale <= today ? latestSale : today;
  const dayCount = Number(end.slice(8, 10));
  const previousMonth = addMonthsToKey(monthKey, -1);
  const previousDayCount = Math.min(dayCount, daysInMonth(previousMonth));
  const current = { from: first, to: end };
  const previous = { from: `${previousMonth}-01`, to: addDaysToKey(`${previousMonth}-01`, previousDayCount - 1) };
  const range = (p: { from: string; to: string }) => ({ gte: indiaDayStart(p.from), lt: indiaDayStart(addDaysToKey(p.to, 1)) });
  return {
    today,
    current,
    previous,
    dayCount,
    previousDayCount,
    includesToday: end === today,
    currentRange: range(current),
    previousRange: range(previous),
    todayRange: range({ from: today, to: today }),
  };
}

function period(p: { from: string; to: string }, totals: { sales: number; orders: number }) {
  return {
    ...p,
    sales: String(Math.round(totals.sales)),
    orders: totals.orders,
    averageOrderValue: totals.orders > 0 ? String(Math.round(totals.sales / totals.orders)) : null,
  };
}

export function toMonthToDateDTO(
  w: MonthToDateWindows,
  current: { sales: number; orders: number },
  previous: { sales: number; orders: number },
  today: { sales: number; orders: number },
): MonthToDateSalesDTO {
  return {
    current: period(w.current, current),
    previous: period(w.previous, previous),
    difference: String(Math.round(current.sales - previous.sales)),
    // Growth % = (current − previous) ÷ previous × 100, to two decimals.
    growthPct: previous.sales === 0 ? null : Math.round(((current.sales - previous.sales) / previous.sales) * 10000) / 100,
    dayCount: w.dayCount,
    previousDayCount: w.previousDayCount,
    includesToday: w.includesToday,
    today: { date: w.today, sales: String(Math.round(today.sales)), orders: today.orders },
  };
}

/** How every sales KPI dates a sale — shown next to the figures so the definition is never ambiguous. */
export const SALE_DATE_BASIS = "Sales are dated by the FMS Dispatched Date, in India time; cancelled bills are excluded.";

/** The FMS sync's state as fms-auto-sync.ts's getFmsSyncStatus reports it. */
export interface SyncStatusInput {
  lastSuccessAt: Date | null;
  lastFailure: { at: Date; message: string } | null;
  rowsNotSynced: number;
  rowProblems: string[];
  rowNotices?: string[];
  lastDataChange?: { at: Date; inserted: number; updated: number; cancelled: number; insertedBills: string[] } | null;
}

/** Data freshness shown next to every set of sales figures: sale-date rule, latest sale, last sync and any sync problem. */
export function toDataFreshness(latestSale: Date | null, sync: SyncStatusInput | null | undefined): DataFreshnessDTO {
  return {
    saleDateBasis: SALE_DATE_BASIS,
    latestSaleDate: latestSale ? indiaDateKey(latestSale) : null,
    lastFmsSyncAt: sync?.lastSuccessAt ? sync.lastSuccessAt.toISOString() : null,
    // Never the upstream text (it can hold URLs/sheet details) — see lib/public-errors.ts.
    syncError: sync?.lastFailure ? { at: sync.lastFailure.at.toISOString(), message: FMS_SYNC_FAILED_PUBLIC } : null,
    rowsNotSynced: sync?.rowsNotSynced ?? 0,
    rowProblems: sync?.rowProblems ?? [],
    rowNotices: sync?.rowNotices ?? [],
    lastImport: sync?.lastDataChange ? { ...sync.lastDataChange, at: sync.lastDataChange.at.toISOString() } : null,
  };
}

/** Roles that may see per-row sync validation details (bill numbers, the offending cell value). */
const ROW_DETAIL_ROLES = new Set(["ADMIN", "MANAGER"]);

/**
 * Per-role view of data freshness. SALES_USER keeps the counts but not the
 * row messages, which can quote a sheet cell's value; the full messages stay
 * in the server log and GET /api/fms/sync-diagnostics (ADMIN).
 */
export function dataFreshnessForRole(dto: DataFreshnessDTO, role: string): DataFreshnessDTO {
  if (ROW_DETAIL_ROLES.has(role)) return dto;
  return {
    ...dto,
    rowProblems: [],
    rowNotices: [],
    rowNoticeCount: dto.rowNotices.length,
    rowDetailsRestricted: true,
  };
}
