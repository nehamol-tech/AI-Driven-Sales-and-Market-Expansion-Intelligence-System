import type {
  ComparableDayDTO,
  ComparablePeriodAnalysisDTO,
  ComparablePeriodSummaryDTO,
  CustomerContributionDTO,
  CustomerSegmentDTO,
  ProductContributionDTO,
  ProductQuantityDTO,
  SalesDayDTO,
} from "@ai-sales/shared";
import { addDaysToKey, indiaDateKey } from "../../lib/india-date.js";
import { checkSheet, loadOrders, sheetFindings, type ExplainOrder, type KpiExplanationPrismaDeps, type LoadSheetResult } from "./kpi-explanation.service.js";
import { latestSaleKey, monthToDateWindows, SALE_DATE_BASIS, toDataFreshness, toMonthToDateDTO, type SyncStatusInput } from "./month-to-date.js";
import { parseProductLines } from "./product-lines.js";
import { isMissingCustomerLabel } from "../fms/fms-order-sync.util.js";

/**
 * Same-date sales growth in detail: the 1st of this month to the latest sale
 * date vs the same calendar dates of last month (monthToDateWindows — the
 * same windows as the dashboard's Sales growth card, so the two never
 * disagree). When the period runs to today, includesToday says so.
 *
 * Orders come from loadOrders — the same records every sales KPI counts:
 * cancelled and superseded bills excluded, negative adjustments already
 * netted into their original bill by the sync, rows the sync rejects absent.
 * Each record is one FMS row, so nothing is counted twice; bill numbers that
 * appear on more than one row are listed, never silently merged.
 */

export const MAX_CUSTOMER_ROWS = 15;
export const MAX_PRODUCT_ROWS = 15;

const rupees = (n: number) => String(Math.round(n));
const pct2 = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 10000) / 100);

function customerKey(o: ExplainOrder): string {
  return o.accountId ?? `name:${o.customerName.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")}`;
}

/** Distinct customers; a bill counted under a blank-Customer-Name placeholder isn't one. */
function countCustomers(orders: ExplainOrder[]): number {
  return new Set(orders.filter((o) => !isMissingCustomerLabel(o.customerName)).map(customerKey)).size;
}

function summarize(orders: ExplainOrder[], from: string, to: string, days: number): ComparablePeriodSummaryDTO {
  const sales = orders.reduce((s, o) => s + o.orderValue, 0);
  return {
    from,
    to,
    days,
    sales: rupees(sales),
    orders: orders.length,
    averageOrderValue: orders.length === 0 ? null : rupees(sales / orders.length),
    averageDailySales: rupees(days === 0 ? 0 : sales / days),
    customers: countCustomers(orders),
  };
}

function byDay(orders: ExplainOrder[]): Map<string, { sales: number; orders: number }> {
  const m = new Map<string, { sales: number; orders: number }>();
  for (const o of orders) {
    const d = indiaDateKey(o.date);
    const e = m.get(d) ?? { sales: 0, orders: 0 };
    e.sales += o.orderValue;
    e.orders += 1;
    m.set(d, e);
  }
  return m;
}

function datesFrom(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDaysToKey(from, i));
}

/** Highest/lowest over the given dates, days without sales included as ₹0. Ties go to the earlier date. */
function extremeDay(dates: string[], totals: Map<string, { sales: number; orders: number }>, pick: "max" | "min"): SalesDayDTO | null {
  let best: SalesDayDTO | null = null;
  let bestSales = 0;
  for (const date of dates) {
    const t = totals.get(date) ?? { sales: 0, orders: 0 };
    if (best === null || (pick === "max" ? t.sales > bestSales : t.sales < bestSales)) {
      best = { date, sales: rupees(t.sales), orders: t.orders };
      bestSales = t.sales;
    }
  }
  return best;
}

function segment(orders: ExplainOrder[], isNew: (o: ExplainOrder) => boolean): { new: CustomerSegmentDTO; repeat: CustomerSegmentDTO } {
  const make = (os: ExplainOrder[]): CustomerSegmentDTO => ({
    customers: countCustomers(os),
    orders: os.length,
    sales: rupees(os.reduce((s, o) => s + o.orderValue, 0)),
  });
  return { new: make(orders.filter(isNew)), repeat: make(orders.filter((o) => !isNew(o))) };
}

function quantities(map: Map<string, number>): ProductQuantityDTO[] {
  return [...map.entries()].map(([unit, quantity]) => ({ unit: unit === "" ? null : unit, quantity: Math.round(quantity * 100) / 100 })).sort((a, b) => b.quantity - a.quantity);
}

interface ProductAcc {
  product: string;
  current: { bills: number; billValue: number; single: number; qty: Map<string, number> };
  previous: { bills: number; billValue: number; single: number; qty: Map<string, number> };
}

function productContributions(current: ExplainOrder[], previous: ExplainOrder[]) {
  const acc = new Map<string, ProductAcc>();
  let billsWithoutProducts = 0;
  let unreadableLines = 0;
  const add = (orders: ExplainOrder[], side: "current" | "previous") => {
    for (const o of orders) {
      const { lines, unreadable } = parseProductLines(o.productAndQty);
      unreadableLines += unreadable.length;
      if (lines.length === 0) {
        billsWithoutProducts += 1;
        continue;
      }
      const distinct = new Set(lines.map((l) => l.key));
      for (const l of lines) {
        let p = acc.get(l.key);
        if (!p) {
          p = { product: l.product, current: { bills: 0, billValue: 0, single: 0, qty: new Map() }, previous: { bills: 0, billValue: 0, single: 0, qty: new Map() } };
          acc.set(l.key, p);
        }
        const s = p[side];
        s.qty.set(l.unit ?? "", (s.qty.get(l.unit ?? "") ?? 0) + l.quantity);
      }
      // A bill counts once per product even when the product is on two lines.
      for (const key of distinct) {
        const s = acc.get(key)![side];
        s.bills += 1;
        s.billValue += o.orderValue;
        if (distinct.size === 1) s.single += o.orderValue;
      }
    }
  };
  add(current, "current");
  add(previous, "previous");
  const currentBills = current.length;
  const rows: ProductContributionDTO[] = [...acc.values()]
    .sort((a, b) => b.current.bills - a.current.bills || b.current.billValue - a.current.billValue || b.previous.bills - a.previous.bills)
    .map((p) => ({
      product: p.product,
      currentBills: p.current.bills,
      previousBills: p.previous.bills,
      currentQuantity: quantities(p.current.qty),
      previousQuantity: quantities(p.previous.qty),
      currentBillValue: rupees(p.current.billValue),
      previousBillValue: rupees(p.previous.billValue),
      shareOfCurrentBillsPct: pct2(p.current.bills, currentBills),
      currentSingleProductSales: rupees(p.current.single),
    }));
  return { rows, billsWithoutProducts, unreadableLines };
}

function customerContributions(current: ExplainOrder[], previous: ExplainOrder[], firstOrderMs: Map<string, number>, currentStartMs: number): CustomerContributionDTO[] {
  const acc = new Map<string, { accountId: string | null; name: string; cs: number; ps: number; co: number; po: number }>();
  const add = (orders: ExplainOrder[], side: "c" | "p") => {
    for (const o of orders) {
      const k = customerKey(o);
      const e = acc.get(k) ?? { accountId: o.accountId, name: o.accountName ?? o.customerName, cs: 0, ps: 0, co: 0, po: 0 };
      if (side === "c") {
        e.cs += o.orderValue;
        e.co += 1;
      } else {
        e.ps += o.orderValue;
        e.po += 1;
      }
      acc.set(k, e);
    }
  };
  add(current, "c");
  add(previous, "p");
  const totalCurrent = current.reduce((s, o) => s + o.orderValue, 0);
  return [...acc.entries()]
    .map(([k, e]) => ({
      accountId: e.accountId,
      name: e.name,
      currentSales: rupees(e.cs),
      previousSales: rupees(e.ps),
      change: rupees(e.cs - e.ps),
      currentOrders: e.co,
      previousOrders: e.po,
      shareOfCurrentPct: pct2(e.cs, totalCurrent),
      isNew: (firstOrderMs.get(k) ?? 0) >= currentStartMs,
      _sort: e.cs,
      _prev: e.ps,
    }))
    .sort((a, b) => b._sort - a._sort || b._prev - a._prev)
    .map(({ _sort: _s, _prev: _p, ...row }) => row);
}

export interface SalesComparisonParams {
  companyId: string;
  now?: Date;
  syncStatus?: SyncStatusInput | null;
  /** Read-only FMS sheet read for the sheet-vs-dashboard check; null when FMS isn't configured. */
  loadSheet?: (() => Promise<LoadSheetResult>) | null;
}

export function buildComparablePeriodAnalysis(
  orders: ExplainOrder[],
  now: Date,
  extras: { syncStatus?: SyncStatusInput | null; sheetWarnings?: string[] } = {},
): ComparablePeriodAnalysisDTO {
  const w = monthToDateWindows(now, latestSaleKey(orders.map((o) => o.date), now));
  const current = orders.filter((o) => o.date >= w.currentRange.gte && o.date < w.currentRange.lt);
  const previous = orders.filter((o) => o.date >= w.previousRange.gte && o.date < w.previousRange.lt);
  const todayOrders = orders.filter((o) => o.date >= w.todayRange.gte && o.date < w.todayRange.lt);
  const sum = (os: ExplainOrder[]) => os.reduce((s, o) => s + o.orderValue, 0);
  const mtd = toMonthToDateDTO(
    w,
    { sales: sum(current), orders: current.length },
    { sales: sum(previous), orders: previous.length },
    { sales: sum(todayOrders), orders: todayOrders.length },
  );

  const firstOrderMs = new Map<string, number>();
  for (const o of orders) {
    const k = customerKey(o);
    firstOrderMs.set(k, Math.min(firstOrderMs.get(k) ?? Infinity, o.date.getTime()));
  }
  const currentStartMs = w.currentRange.gte.getTime();
  const previousStartMs = w.previousRange.gte.getTime();

  const currentDates = datesFrom(w.current.from, w.dayCount);
  const previousDates = datesFrom(w.previous.from, w.previousDayCount);
  const curDays = byDay(current);
  const prevDays = byDay(previous);
  const days: ComparableDayDTO[] = currentDates.map((date, i) => {
    const prevDate = previousDates[i] ?? null;
    const c = curDays.get(date) ?? { sales: 0, orders: 0 };
    const p = prevDate ? (prevDays.get(prevDate) ?? { sales: 0, orders: 0 }) : null;
    return {
      day: i + 1,
      currentDate: date,
      currentSales: rupees(c.sales),
      currentOrders: c.orders,
      previousDate: prevDate,
      previousSales: p ? rupees(p.sales) : null,
      previousOrders: p ? p.orders : null,
    };
  });

  const repeated = new Map<string, ExplainOrder[]>();
  for (const o of [...current, ...previous]) if (o.billNo) repeated.set(o.billNo, [...(repeated.get(o.billNo) ?? []), o]);
  const repeatedBillNumbers = [...repeated.entries()]
    .filter(([, os]) => os.length > 1)
    .map(([billNo, os]) => ({ billNo, orders: os.length, customers: [...new Set(os.map((o) => o.accountName ?? o.customerName))] }));

  const customers = customerContributions(current, previous, firstOrderMs, currentStartMs);
  const products = productContributions(current, previous);

  const warnings: string[] = [];
  if (w.includesToday) warnings.push(`The period runs to today (${w.today}), which is still in progress: today's figure will grow as more of today's FMS sales sync, while last month's ${w.previous.to} is a full day.`);
  if (w.previousDayCount !== w.dayCount) {
    warnings.push(`Last month has only ${w.previousDayCount} days, so ${w.dayCount} days of this month are compared with ${w.previousDayCount} days of last month.`);
  }
  for (const r of repeatedBillNumbers) {
    warnings.push(
      `Bill No. ${r.billNo} appears on ${r.orders} separate FMS rows (${r.customers.join(", ")}). Each row is counted once as its own order; check the sheet if this is a numbering mistake.`,
    );
  }
  if (products.billsWithoutProducts + products.unreadableLines > 0) {
    warnings.push(
      `Product breakdown: ${products.billsWithoutProducts} bill(s) have no product text and ${products.unreadableLines} product line(s) don't read as "Product - Qty Unit"; they're left out of the product table only (sales totals still include them).`,
    );
  }
  warnings.push(...(extras.sheetWarnings ?? []));

  const latest = orders.reduce<Date | null>((m, o) => (!m || o.date > m ? o.date : m), null);
  return {
    generatedAt: now.toISOString(),
    saleDateBasis: SALE_DATE_BASIS,
    dataFreshness: toDataFreshness(latest, extras.syncStatus),
    current: summarize(current, w.current.from, w.current.to, w.dayCount),
    previous: summarize(previous, w.previous.from, w.previous.to, w.previousDayCount),
    difference: mtd.difference,
    growthPct: mtd.growthPct,
    today: mtd.today,
    includesToday: w.includesToday,
    days,
    highestDay: { current: extremeDay(currentDates, curDays, "max"), previous: extremeDay(previousDates, prevDays, "max") },
    lowestDay: {
      current: extremeDay(currentDates, curDays, "min"),
      previous: extremeDay(previousDates, prevDays, "min"),
    },
    newVsRepeat: {
      current: segment(current, (o) => (firstOrderMs.get(customerKey(o)) ?? 0) >= currentStartMs),
      previous: segment(previous, (o) => (firstOrderMs.get(customerKey(o)) ?? 0) >= previousStartMs),
    },
    customers: { rows: customers.slice(0, MAX_CUSTOMER_ROWS), total: customers.length },
    products: { rows: products.rows.slice(0, MAX_PRODUCT_ROWS), total: products.rows.length, billsWithoutProducts: products.billsWithoutProducts, unreadableLines: products.unreadableLines },
    repeatedBillNumbers,
    warnings,
  };
}

/**
 * Short per-company cache: the analysis reads every sales record and the FMS
 * sheet check, and the Sales Growth page polls it. Cleared whenever an FMS
 * sync changes data (clearSalesDerivedCaches), keyed by India date so it never
 * spans midnight, and the sync status is refreshed on every hit.
 */
const COMPARABLE_CACHE_TTL_MS = 60_000;
const comparableCache = new Map<string, { dto: ComparablePeriodAnalysisDTO; latestSale: Date | null; expiresAtMs: number }>();

export function clearComparablePeriodCache(): void {
  comparableCache.clear();
}

export async function getComparablePeriodAnalysis(deps: KpiExplanationPrismaDeps, params: SalesComparisonParams): Promise<ComparablePeriodAnalysisDTO> {
  const now = params.now ?? new Date();
  const key = `${params.companyId}|${indiaDateKey(now)}`;
  const hit = comparableCache.get(key);
  if (hit && hit.expiresAtMs > now.getTime()) {
    return { ...hit.dto, dataFreshness: toDataFreshness(hit.latestSale, params.syncStatus) };
  }
  const orders = await loadOrders(deps, params.companyId);
  const sheet = await checkSheet(params.loadSheet ?? null, orders, now);
  const sheetWarnings: string[] = [];
  if (sheet?.status === "ok") {
    sheetWarnings.push(...sheetFindings("this month", sheet.current).warnings, ...sheetFindings("the same days last month", sheet.previous).warnings);
  } else if (sheet?.status === "unavailable") {
    sheetWarnings.push("The FMS sheet couldn't be read to double-check these totals (details are in the server log); the figures come from the last synced records.");
  }
  const dto = buildComparablePeriodAnalysis(orders, now, { syncStatus: params.syncStatus, sheetWarnings });
  // An unreadable sheet isn't cached, so the next request tries the check again.
  if (sheet?.status !== "unavailable") {
    const latestSale = orders.reduce<Date | null>((m, o) => (!m || o.date > m ? o.date : m), null);
    comparableCache.set(key, { dto, latestSale, expiresAtMs: now.getTime() + COMPARABLE_CACHE_TTL_MS });
  }
  return dto;
}
