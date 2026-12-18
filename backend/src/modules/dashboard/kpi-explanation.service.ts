/* eslint-disable @typescript-eslint/no-explicit-any */
import { FMS_UNAVAILABLE_PUBLIC, logUpstreamFailure } from "../../lib/public-errors.js";
import type {
  KpiCellFormat,
  KpiDirection,
  KpiExplanationDTO,
  KpiExplanationNarrative,
  KpiFigure,
  KpiKey,
  KpiSupportingTable,
  KpiTableColumn,
  FmsRawRow,
  KpiTableRow,
  OverdueAgeBucket,
} from "@ai-sales/shared";
import type { AIProvider } from "../../lib/ai/ai-provider.interface.js";
import { indiaDateKey, indiaDayStart, indiaMonthKey } from "../../lib/india-date.js";
import { aggregateMonthlyRevenue, computeGrowthRate, peekCachedRevenueAnalytics, toGrowthBasis } from "../revenue-analytics/revenue-analytics.service.js";
import { latestSaleKey, monthToDateWindows, SALE_DATE_BASIS, toMonthToDateDTO } from "./month-to-date.js";
import { parseProductLines } from "./product-lines.js";
import { reconcileSheetRange, type SheetReconciliation } from "./sales-reconciliation.js";
import { ageBucketOf, todayInIndia, type LoadOverdueResult } from "../opportunities/overdue.service.js";
import { buildKpiExplanationPrompt, parseAIKpiExplanation, type KpiExplanationEvidence } from "./kpi-explanation.prompt.js";

/**
 * KPI explanations for the dashboard cards (GET /api/dashboard/kpi-explanations/:kpi).
 *
 * Every number is computed here, deterministically, with the same rules the
 * card itself uses (dashboard.service.ts, revenue-analytics' computeGrowthRate,
 * overdue.service.ts). The AI only writes prose around those facts; its answer
 * is discarded if it cites a number that isn't in the evidence, and a
 * rule-based narrative is used instead. Read-only throughout: the FMS sheets
 * are only read through the existing cached client.
 */

export interface KpiExplanationPrismaDeps {
  salesRecord: {
    findMany(args: any): Promise<any[]>;
    count(args: any): Promise<number>;
  };
  distributor: {
    findMany(args: any): Promise<any[]>;
  };
  product: {
    findMany(args: any): Promise<any[]>;
  };
}

/** Length of the "recent" and "previous" comparison windows for the count/total KPIs. */
export const KPI_WINDOW_DAYS = 30;
const MAX_TABLE_ROWS = 10;
const MAX_OVERDUE_ACCOUNT_ROWS = 15;
const MAX_OVERDUE_BILL_ROWS = 25;
/** Rows per table handed to the AI — enough context, bounded prompt size. */
const MAX_PROMPT_ROWS_PER_TABLE = 8;
const KPI_AI_MAX_TOKENS = 900;
export const KPI_EXPLANATION_CACHE_TTL_MS = 10 * 60_000;

const MS_PER_DAY = 86_400_000;
const IST = "Asia/Kolkata";

/* -------------------------------------------------------------------------
 * Formatting helpers — the same text goes to the UI and to the AI, so the
 * AI's numbers can be checked against it.
 * ---------------------------------------------------------------------- */

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

function count(n: number, word: string, pluralWord = `${word}s`): string {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? word : pluralWord}`;
}

function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return round1(((current - previous) / previous) * 100);
}

function directionOf(current: number | null, previous: number | null): KpiDirection {
  if (current === null || previous === null) return "unknown";
  if (current > previous) return "increased";
  if (current < previous) return "decreased";
  return "unchanged";
}

function upDown(changePct: number): string {
  return changePct > 0 ? `up ${changePct}%` : changePct < 0 ? `down ${Math.abs(changePct)}%` : "unchanged (0%)";
}

/** Calendar date in India time, e.g. "4 Dec 2026". */
function istDate(d: Date): string {
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: IST });
}

function monthLabel(monthKey: string): string {
  return new Date(`${monthKey}-01T00:00:00Z`).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
}

function formatCell(value: string | number | null, format: KpiCellFormat): string {
  if (value === null || value === "") return "—";
  if (format === "currency") return inr(Number(value));
  if (format === "number") return Number(value).toLocaleString("en-IN");
  if (format === "percent") return `${value}%`;
  return String(value);
}

function formatFigure(f: KpiFigure): string {
  return f.value === null ? "not available" : formatCell(f.value, f.format);
}

function table(
  id: string,
  title: string,
  description: string | null,
  columns: KpiTableColumn[],
  rows: KpiTableRow[],
  totalRows: number,
  emptyMessage: string,
): KpiSupportingTable {
  return { id, title, description, columns, rows, totalRows, emptyMessage };
}

/* -------------------------------------------------------------------------
 * Orders and comparison windows
 * ---------------------------------------------------------------------- */

export interface ExplainOrder {
  date: Date;
  orderValue: number;
  customerName: string;
  accountId: string | null;
  accountName: string | null;
  productId: string | null;
  productName: string | null;
  distributorId: string | null;
  billNo: string | null;
  productAndQty: string | null;
  /** FMS row key ("<Bill No.>|<timestamp>"); null for manual/CSV entries. */
  externalRef: string | null;
}

function toExplainOrder(r: any): ExplainOrder {
  const fms = (r.metadata as { fms?: Record<string, unknown> } | null)?.fms;
  const text = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());
  return {
    date: new Date(r.date),
    orderValue: Number(r.orderValue),
    customerName: r.customerName,
    accountId: r.accountId ?? null,
    accountName: r.account?.name ?? null,
    productId: r.productId ?? null,
    productName: r.product?.name ?? null,
    distributorId: r.distributorId ?? null,
    billNo: text(fms?.billNo),
    productAndQty: text(fms?.productAndQty),
    externalRef: r.externalRef ?? null,
  };
}

/**
 * Two back-to-back windows aligned to whole India-time days: "recent" is the
 * last KPI_WINDOW_DAYS days including today, "prior" the same length before
 * it. Order dates are stored as India-time midnights, so day alignment keeps
 * each order in exactly the window its calendar date says.
 */
export interface KpiWindows {
  recentStartMs: number; // exclusive
  endMs: number; // inclusive
  priorStartMs: number; // exclusive
  recentLabel: string;
  priorLabel: string;
  inRecent(d: Date): boolean;
  inPrior(d: Date): boolean;
}

export function kpiWindows(now: Date, days = KPI_WINDOW_DAYS): KpiWindows {
  const tomorrowStartMs = Date.parse(`${todayInIndia(now)}T00:00:00+05:30`) + MS_PER_DAY;
  const endMs = tomorrowStartMs - 1;
  const recentStartMs = endMs - days * MS_PER_DAY;
  const priorStartMs = endMs - 2 * days * MS_PER_DAY;
  const label = (startExclusiveMs: number, endInclusiveMs: number) => `${istDate(new Date(startExclusiveMs + 1))} – ${istDate(new Date(endInclusiveMs))}`;
  return {
    recentStartMs,
    endMs,
    priorStartMs,
    recentLabel: label(recentStartMs, endMs),
    priorLabel: label(priorStartMs, recentStartMs),
    inRecent: (d) => d.getTime() > recentStartMs && d.getTime() <= endMs,
    inPrior: (d) => d.getTime() > priorStartMs && d.getTime() <= recentStartMs,
  };
}

interface CustomerChange {
  accountId: string | null;
  name: string;
  recentValue: number;
  priorValue: number;
  recentCount: number;
  priorCount: number;
  firstOrderMs: number;
}

/** Per-customer totals in two periods; customers are keyed by linked account, else by exact name. */
function customerChanges(orders: ExplainOrder[], inRecent: (o: ExplainOrder) => boolean, inPrior: (o: ExplainOrder) => boolean): CustomerChange[] {
  const byKey = new Map<string, CustomerChange>();
  for (const o of orders) {
    const key = o.accountId ?? `name:${o.customerName.trim().toLowerCase()}`;
    let c = byKey.get(key);
    if (!c) {
      c = { accountId: o.accountId, name: o.accountName ?? o.customerName, recentValue: 0, priorValue: 0, recentCount: 0, priorCount: 0, firstOrderMs: Infinity };
      byKey.set(key, c);
    }
    c.firstOrderMs = Math.min(c.firstOrderMs, o.date.getTime());
    if (inRecent(o)) {
      c.recentValue += o.orderValue;
      c.recentCount += 1;
    } else if (inPrior(o)) {
      c.priorValue += o.orderValue;
      c.priorCount += 1;
    }
  }
  return [...byKey.values()];
}

/**
 * One customer's drop between two periods, worded from their actual orders:
 * a customer with even one order in the recent period is never described as
 * not having ordered — only a customer with none is.
 */
export function customerDeclineReason(p: {
  name: string;
  recentCount: number;
  recentValue: number;
  priorValue: number;
  /** e.g. "this month", "in the last 30 days". */
  recentLabel: string;
  /** The recent period's dates, shown with its amount (e.g. "1–7 Dec 2026"). */
  recentPeriod?: string;
  /** e.g. "1–7 Nov 2026", "the previous 30 days". */
  priorLabel: string;
  /** Monthly averages (sales-growth basis) rather than period totals. */
  perMonth?: boolean;
}): string {
  const less = inr(p.priorValue - p.recentValue);
  const per = p.perMonth ? " a month" : "";
  if (p.recentCount > 0) {
    return `${p.name} has placed ${p.recentCount === 1 ? "an order" : `${p.recentCount} orders`} ${p.recentLabel} (${p.recentPeriod ? `${p.recentPeriod}: ` : ""}${inr(p.recentValue)}${per}), but purchases are ${less}${per} lower than the comparison period (${p.priorLabel}: ${inr(p.priorValue)}${per}).`;
  }
  return `${p.name} has not placed an order ${p.recentLabel}${p.recentPeriod ? ` (${p.recentPeriod})` : ""} yet; they bought ${inr(p.priorValue)}${per} in ${p.priorLabel}.`;
}

function accountHref(accountId: string | null): string | null {
  return accountId ? `/leads/accounts/${accountId}` : null;
}

function billHref(billNo: string | null): string | null {
  return billNo ? `/opportunities/overdue/bills/${encodeURIComponent(billNo)}` : null;
}

const PRODUCT_TEXT_GAP =
  'Orders are not linked to catalog products — the product is recorded as free text in the FMS "Product and Qty" column — so sales can\'t be broken down by product reliably. The order lists show that text exactly as entered.';
const NO_CAUSE_GAP = "The data shows which customers ordered more or less, but not why: pricing, stock, delivery or customer-side reasons are not recorded in the system.";

/**
 * Products as written in the FMS "Product & Qty" text: how many bills include
 * each one. Bill counts only — a bill has one amount for all its products, so
 * per-product rupees would be invented.
 */
function productTextTable(current: ExplainOrder[], previous: ExplainOrder[], currentLabel: string, previousLabel: string): KpiSupportingTable | null {
  const acc = new Map<string, { name: string; cur: number; prev: number }>();
  const add = (orders: ExplainOrder[], side: "cur" | "prev") => {
    for (const o of orders) {
      for (const l of new Map(parseProductLines(o.productAndQty).lines.map((x) => [x.key, x])).values()) {
        const p = acc.get(l.key) ?? { name: l.product, cur: 0, prev: 0 };
        p[side] += 1;
        acc.set(l.key, p);
      }
    }
  };
  add(current, "cur");
  add(previous, "prev");
  if (acc.size === 0) return null;
  const rows = [...acc.values()].sort((a, b) => b.cur - a.cur || b.prev - a.prev);
  return table(
    "products",
    "Products on the bills",
    'Number of bills that include each product, as written in the FMS "Product & Qty" column. Bills don\'t show a price per product, so these are bill counts, not rupee sales.',
    [
      { key: "product", label: "Product", format: "text" },
      { key: "recent", label: `Bills, ${currentLabel}`, format: "number" },
      { key: "prior", label: `Bills, ${previousLabel}`, format: "number" },
      { key: "change", label: "Change", format: "number" },
    ],
    rows.slice(0, MAX_TABLE_ROWS).map((p) => ({ cells: { product: p.name, recent: p.cur, prior: p.prev, change: p.cur - p.prev }, href: null })),
    rows.length,
    "",
  );
}

/** Product breakdown table — only when orders are actually linked to catalog products. */
function productTable(
  orders: ExplainOrder[],
  inRecent: (o: ExplainOrder) => boolean,
  inPrior: (o: ExplainOrder) => boolean,
  recentLabel: string,
  priorLabel: string,
): KpiSupportingTable | null {
  const linked = orders.filter((o) => o.productId);
  if (linked.length === 0) return null;
  const byId = new Map<string, { name: string; recent: number; prior: number; recentCount: number }>();
  for (const o of linked) {
    const p = byId.get(o.productId!) ?? { name: o.productName ?? "Unknown product", recent: 0, prior: 0, recentCount: 0 };
    if (inRecent(o)) {
      p.recent += o.orderValue;
      p.recentCount += 1;
    } else if (inPrior(o)) p.prior += o.orderValue;
    byId.set(o.productId!, p);
  }
  const rows = [...byId.values()].filter((p) => p.recent !== 0 || p.prior !== 0).sort((a, b) => Math.abs(b.recent - b.prior) - Math.abs(a.recent - a.prior));
  return table(
    "products",
    "Products driving the change",
    "Catalog products, sorted by the size of the change.",
    [
      { key: "product", label: "Product", format: "text" },
      { key: "recent", label: recentLabel, format: "currency" },
      { key: "prior", label: priorLabel, format: "currency" },
      { key: "change", label: "Change", format: "currency" },
      { key: "orders", label: "Orders (recent)", format: "number" },
    ],
    rows.slice(0, MAX_TABLE_ROWS).map((p) => ({
      cells: { product: p.name, recent: Math.round(p.recent), prior: Math.round(p.prior), change: Math.round(p.recent - p.prior), orders: p.recentCount },
      href: "/products",
    })),
    rows.length,
    "No product-linked orders in either period.",
  );
}

function largestOrdersTable(orders: ExplainOrder[], title: string, description: string | null): KpiSupportingTable {
  const sorted = [...orders].sort((a, b) => b.orderValue - a.orderValue);
  return table(
    "largest-orders",
    title,
    description,
    [
      { key: "date", label: "Date", format: "date" },
      { key: "billNo", label: "Bill No.", format: "text" },
      { key: "customer", label: "Customer", format: "text" },
      { key: "product", label: "Product and Qty", format: "text" },
      { key: "value", label: "Order value", format: "currency" },
    ],
    sorted.slice(0, MAX_TABLE_ROWS).map((o) => ({
      cells: { date: istDate(o.date), billNo: o.billNo, customer: o.accountName ?? o.customerName, product: o.productAndQty ?? o.productName, value: Math.round(o.orderValue) },
      href: billHref(o.billNo),
    })),
    sorted.length,
    "No orders in this period.",
  );
}

/** Shell for a KPI that has nothing to explain yet. */
function insufficientDTO(kpi: KpiKey, title: string, format: KpiFigure["format"], now: Date, reason: string, links: KpiExplanationDTO["links"], dataSources: string[]): KpiExplanationDTO {
  return {
    kpi,
    title,
    generatedAt: now.toISOString(),
    dataAsOf: now.toISOString(),
    comparisonLabel: null,
    current: { label: title, value: null, format },
    previous: { label: "Previous period", value: null, format },
    previousUnavailableReason: reason,
    changePct: null,
    direction: "unknown",
    calculation: { formula: "", steps: [] },
    verifiedFacts: [],
    explanation: { method: "RULE_BASED", summary: reason, possibleReasons: [], recommendations: [] },
    evidenceGaps: [reason],
    warnings: [],
    tables: [],
    links,
    dataSources,
  };
}

const SALES_SOURCES = ["Sales records in the app database (orders synced from FMS and any manual/CSV entries), excluding cancelled bills"];

/* -------------------------------------------------------------------------
 * Total sales / Orders — cumulative all-time values, explained through what
 * was added in the last 30 days versus the 30 days before.
 * ---------------------------------------------------------------------- */

interface Built {
  dto: KpiExplanationDTO;
  /** False when there is too little to explain for an AI call to add anything. */
  aiEligible: boolean;
}

export function explainSalesActivity(kind: "total-sales" | "orders", orders: ExplainOrder[], cancelledRecent: number, now: Date): Built {
  const isSales = kind === "total-sales";
  const title = isSales ? "Total sales" : "Orders";
  const format = isSales ? "currency" : "number";
  const links = [
    { label: "Revenue analytics", href: "/revenue-analytics" },
    { label: "Sales records", href: "/sales" },
  ];
  if (orders.length === 0) {
    return { dto: insufficientDTO(kind, title, format, now, "There are no sales records on file yet, so there is nothing to explain.", links, SALES_SOURCES), aiEligible: false };
  }

  const w = kpiWindows(now);
  const measure = (o: ExplainOrder) => (isSales ? o.orderValue : 1);
  const show = (n: number) => (isSales ? inr(n) : count(n, "order"));
  const inRecent = (o: ExplainOrder) => w.inRecent(o.date);
  const inPrior = (o: ExplainOrder) => w.inPrior(o.date);

  const current = orders.reduce((s, o) => s + measure(o), 0);
  const previous = orders.filter((o) => o.date.getTime() <= w.recentStartMs).reduce((s, o) => s + measure(o), 0);
  const recent = orders.filter(inRecent);
  const prior = orders.filter(inPrior);
  const recentValue = recent.reduce((s, o) => s + o.orderValue, 0);
  const priorValue = prior.reduce((s, o) => s + o.orderValue, 0);
  const periodNow = isSales ? recentValue : recent.length;
  const periodBefore = isSales ? priorValue : prior.length;
  const periodChange = pctChange(periodNow, periodBefore);
  const changePct = pctChange(current, previous);

  const firstMs = Math.min(...orders.map((o) => o.date.getTime()));
  const lastMs = Math.max(...orders.map((o) => o.date.getTime()));
  const customers = customerChanges(orders, inRecent, inPrior);
  const delta = (c: CustomerChange) => (isSales ? c.recentValue - c.priorValue : c.recentCount - c.priorCount);
  const movers = customers.filter((c) => delta(c) !== 0).sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)));
  const newCustomers = customers.filter((c) => c.firstOrderMs > w.recentStartMs && c.firstOrderMs <= w.endMs);
  const lapsed = customers.filter((c) => c.priorCount > 0 && c.recentCount === 0).sort((a, b) => b.priorValue - a.priorValue);
  const activeRecent = customers.filter((c) => c.recentCount > 0).length;
  const activePrior = customers.filter((c) => c.priorCount > 0).length;
  const topRecent = [...customers].sort((a, b) => b.recentValue - a.recentValue)[0];

  const facts: string[] = [
    isSales
      ? `The card shows ${inr(current)}: the sum of all ${count(orders.length, "non-cancelled order")} on file, dated ${istDate(new Date(firstMs))} to ${istDate(new Date(lastMs))}.`
      : `The card shows ${current.toLocaleString("en-IN")}: the number of non-cancelled orders on file, dated ${istDate(new Date(firstMs))} to ${istDate(new Date(lastMs))}.`,
    `This is a running all-time total, so it can only rise or stay flat. Whether the business is speeding up or slowing down shows in the 30-day comparison below.`,
    `Last 30 days (${w.recentLabel}): ${count(recent.length, "order")} worth ${inr(recentValue)}.`,
    `Previous 30 days (${w.priorLabel}): ${count(prior.length, "order")} worth ${inr(priorValue)}.`,
    periodChange === null
      ? `There were no ${isSales ? "sales" : "orders"} in the previous 30 days, so a period-over-period percentage can't be calculated.`
      : `New ${isSales ? "sales" : "orders"} in the last 30 days were ${upDown(periodChange)} versus the previous 30 days.`,
  ];
  if (recent.length > 0 && prior.length > 0) {
    facts.push(`Average order value: ${inr(recentValue / recent.length)} in the last 30 days vs ${inr(priorValue / prior.length)} in the previous 30 days.`);
  }
  facts.push(`${count(activeRecent, "customer")} ordered in the last 30 days, versus ${activePrior} in the previous 30 days.`);
  facts.push(
    newCustomers.length > 0
      ? `${count(newCustomers.length, "customer")} placed their first-ever order in the last 30 days, worth ${inr(newCustomers.reduce((s, c) => s + c.recentValue, 0))} in total.`
      : "No customer placed a first-ever order in the last 30 days.",
  );
  if (lapsed.length > 0) {
    facts.push(`${count(lapsed.length, "customer")} who ordered in the previous 30 days (${inr(lapsed.reduce((s, c) => s + c.priorValue, 0))} then) ${lapsed.length === 1 ? "has" : "have"} not ordered in the last 30 days.`);
  }
  if (topRecent && topRecent.recentValue > 0 && recentValue > 0) {
    facts.push(`Largest customer in the last 30 days: ${topRecent.name}, ${inr(topRecent.recentValue)} (${round1((topRecent.recentValue / recentValue) * 100)}% of the period's sales).`);
  }
  if (cancelledRecent > 0) facts.push(`${count(cancelledRecent, "bill")} dated in the last 30 days ${cancelledRecent === 1 ? "was" : "were"} cancelled and ${cancelledRecent === 1 ? "is" : "are"} excluded from these figures.`);

  const gaps = [NO_CAUSE_GAP];
  if (!orders.some((o) => o.productId)) gaps.unshift(PRODUCT_TEXT_GAP);

  const customerColumns: KpiTableColumn[] = isSales
    ? [
        { key: "customer", label: "Customer", format: "text" },
        { key: "recent", label: "Last 30 days", format: "currency" },
        { key: "prior", label: "Previous 30 days", format: "currency" },
        { key: "change", label: "Change", format: "currency" },
        { key: "orders", label: "Orders (last 30 days)", format: "number" },
      ]
    : [
        { key: "customer", label: "Customer", format: "text" },
        { key: "recent", label: "Orders, last 30 days", format: "number" },
        { key: "prior", label: "Orders, previous 30 days", format: "number" },
        { key: "change", label: "Change", format: "number" },
        { key: "sales", label: "Sales (last 30 days)", format: "currency" },
      ];
  const tables: KpiSupportingTable[] = [
    table(
      "customers",
      "Customers driving the change",
      "Customers whose ordering changed most between the two 30-day periods.",
      customerColumns,
      movers.slice(0, MAX_TABLE_ROWS).map((c): KpiTableRow => ({
        cells: isSales
          ? { customer: c.name, recent: Math.round(c.recentValue), prior: Math.round(c.priorValue), change: Math.round(c.recentValue - c.priorValue), orders: c.recentCount }
          : { customer: c.name, recent: c.recentCount, prior: c.priorCount, change: c.recentCount - c.priorCount, sales: Math.round(c.recentValue) },
        href: accountHref(c.accountId),
      })),
      movers.length,
      "No customer's ordering changed between the two periods.",
    ),
  ];
  const products = productTable(orders, inRecent, inPrior, "Last 30 days", "Previous 30 days");
  if (products) tables.push(products);
  tables.push(largestOrdersTable(recent, "Largest orders in the last 30 days", `Orders dated ${w.recentLabel}.`));

  // Rule-based narrative: only restates the facts above.
  const added = current - previous;
  const topDown = movers.find((c) => delta(c) < 0);
  const topUp = movers.find((c) => delta(c) > 0);
  const summary = [
    changePct === null
      ? `${title} is ${show(current)}.`
      : `${title} ${added > 0 ? `rose ${changePct}% to ${show(current)}` : `stayed at ${show(current)}`}, with ${show(isSales ? recentValue : recent.length)} added in the last 30 days.`,
    periodChange === null
      ? ""
      : `That is ${upDown(periodChange)} on the previous 30 days (${show(periodNow)} vs ${show(periodBefore)}), so the pace of new ${isSales ? "sales" : "orders"} has ${periodChange > 0 ? "picked up" : periodChange < 0 ? "slowed" : "held steady"}.`,
  ]
    .filter(Boolean)
    .join(" ");
  const possibleReasons: string[] = [];
  if (topDown) {
    possibleReasons.push(
      isSales
        ? customerDeclineReason({ name: topDown.name, recentCount: topDown.recentCount, recentValue: topDown.recentValue, priorValue: topDown.priorValue, recentLabel: "in the last 30 days", priorLabel: "the previous 30 days" })
        : `${topDown.name} placed ${count(topDown.recentCount, "order")} in the last 30 days versus ${topDown.priorCount} in the previous 30 days${topDown.recentCount === 0 ? " — none yet in the last 30 days" : ""}.`,
    );
  }
  if (topUp) possibleReasons.push(`${topUp.name} ordered ${isSales ? `${inr(delta(topUp))} more` : `${count(delta(topUp), "more order", "more orders")}`} than in the previous 30 days, which may reflect a larger requirement or a successful follow-up.`);
  if (lapsed.length > 0) possibleReasons.push(`${count(lapsed.length, "customer")} who bought in the previous 30 days ${lapsed.length === 1 ? "hasn't" : "haven't"} reordered yet; they may be between order cycles or buying elsewhere.`);
  const recommendations: string[] = [];
  if (lapsed.length > 0) recommendations.push(`Call the customers who ordered in the previous 30 days but not since, starting with ${lapsed[0].name} (${inr(lapsed[0].priorValue)} last period).`);
  if (topDown) recommendations.push(`Check in with ${topDown.name} about their lower ordering this month.`);
  if (topUp) recommendations.push(`Keep ${topUp.name} well supplied — their ordering is up.`);
  if (recommendations.length === 0) recommendations.push("Review the customer table below for the biggest changes between the two periods.");

  return {
    dto: {
      kpi: kind,
      title,
      generatedAt: now.toISOString(),
      dataAsOf: now.toISOString(),
      comparisonLabel: `Today vs 30 days ago (${istDate(new Date(w.recentStartMs))})`,
      current: { label: `${title} today`, value: String(Math.round(current)), format },
      previous: { label: `${title} as of ${istDate(new Date(w.recentStartMs))}`, value: String(Math.round(previous)), format },
      previousUnavailableReason: null,
      changePct,
      direction: directionOf(current, previous),
      calculation: {
        formula: isSales
          ? "Total sales = sum of order value over every non-cancelled order. Change = (total today − total 30 days ago) ÷ total 30 days ago × 100."
          : "Orders = count of every non-cancelled order. Change = (count today − count 30 days ago) ÷ count 30 days ago × 100.",
        steps: [
          { label: `${title} today`, value: String(Math.round(current)), format },
          { label: `${title} as of ${istDate(new Date(w.recentStartMs))}`, value: String(Math.round(previous)), format },
          { label: "Added in the last 30 days", value: String(Math.round(current - previous)), format },
          { label: "Change", value: changePct === null ? "Not computable (nothing before)" : `${changePct}`, format: changePct === null ? "text" : "percent" },
        ],
      },
      verifiedFacts: facts,
      explanation: { method: "RULE_BASED", summary, possibleReasons, recommendations },
      evidenceGaps: gaps,
      warnings: [],
      tables,
      links,
      dataSources: SALES_SOURCES,
    },
    aiEligible: true,
  };
}

/* -------------------------------------------------------------------------
 * Sales growth — exactly revenue-analytics' computeGrowthRate: average
 * monthly sales of the completed months of the latest quarter vs the full
 * quarter before. The month in progress is reported, never counted.
 * ---------------------------------------------------------------------- */

function monthRangeLabel(monthKeys: string[]): string {
  return monthKeys.length === 1 ? monthLabel(monthKeys[0]) : `${monthLabel(monthKeys[0])} – ${monthLabel(monthKeys[monthKeys.length - 1])}`;
}

export function explainSalesGrowth(orders: ExplainOrder[], now: Date, cardValue: number | null): Built {
  const title = "Sales growth";
  const links = [
    { label: "Detailed sales growth", href: "/sales-growth" },
    { label: "Revenue analytics", href: "/revenue-analytics" },
    { label: "Sales records", href: "/sales" },
  ];
  const monthly = aggregateMonthlyRevenue(orders);
  const growth = computeGrowthRate(monthly, now);
  if (growth.status !== "ok") {
    return { dto: insufficientDTO("sales-growth", title, "percent", now, growth.reason, links, SALES_SOURCES), aiEligible: false };
  }

  const recentKeys = growth.recentMonths.map((m) => m.monthKey);
  const priorKeys = growth.priorMonths.map((m) => m.monthKey);
  const recentSet = new Set(recentKeys);
  const priorSet = new Set(priorKeys);
  const inRecent = (o: ExplainOrder) => recentSet.has(indiaMonthKey(o.date));
  const inPrior = (o: ExplainOrder) => priorSet.has(indiaMonthKey(o.date));
  const recentRange = monthRangeLabel(recentKeys);
  const priorRange = monthRangeLabel(priorKeys);
  const nRecent = recentKeys.length;
  const nPrior = priorKeys.length;
  const recentOrders = orders.filter(inRecent);
  const priorOrders = orders.filter(inPrior);
  const latestOrder = orders.reduce<Date | null>((max, o) => (!max || o.date > max ? o.date : max), null);
  const ongoing = toGrowthBasis(growth, monthly, now, latestOrder)?.ongoingMonth ?? null;

  const facts: string[] = [
    `Average monthly sales went from ${inr(growth.priorAvg)} in ${priorRange} (${count(nPrior, "completed month")}) to ${inr(growth.recentAvg)} in ${recentRange} (${count(nRecent, "completed month")}): ${upDown(growth.value)}.`,
  ];
  if (ongoing) {
    facts.push(
      `${monthLabel(ongoing.monthKey)} is still in progress: ${inr(Number(ongoing.revenue))} from ${count(ongoing.orderCount, "order")} up to ${istDate(indiaDayStart(ongoing.throughDate))}. It is shown separately and not counted in the growth rate until the month closes.`,
    );
  }
  if (cardValue !== null && cardValue !== growth.value) {
    facts.push(`The dashboard card shows ${cardValue}%, calculated earlier; with the orders synced since then the same calculation now gives ${growth.value}%.`);
  }
  const emptyMonths = [...growth.priorMonths, ...growth.recentMonths].filter((m) => m.orderCount === 0);
  if (emptyMonths.length > 0) facts.push(`${emptyMonths.map((m) => monthLabel(m.monthKey)).join(", ")} had no orders and ${emptyMonths.length === 1 ? "counts" : "count"} as ₹0.`);

  const avgOrdersRecent = round1(recentOrders.length / nRecent);
  const avgOrdersPrior = round1(priorOrders.length / nPrior);
  const ordersChange = pctChange(avgOrdersRecent, avgOrdersPrior);
  facts.push(`Orders per month: ${avgOrdersPrior} on average in ${priorRange} vs ${avgOrdersRecent} in ${recentRange}${ordersChange === null ? "" : ` (${upDown(ordersChange)})`}.`);
  if (recentOrders.length > 0 && priorOrders.length > 0) {
    const aovRecent = recentOrders.reduce((s, o) => s + o.orderValue, 0) / recentOrders.length;
    const aovPrior = priorOrders.reduce((s, o) => s + o.orderValue, 0) / priorOrders.length;
    const aovChange = pctChange(aovRecent, aovPrior);
    facts.push(`Average order value: ${inr(aovPrior)} vs ${inr(aovRecent)}${aovChange === null ? "" : ` (${upDown(aovChange)})`}.`);
  }

  const customers = customerChanges(orders, inRecent, inPrior);
  const perMonth = (c: CustomerChange) => ({ recent: c.recentValue / nRecent, prior: c.priorValue / nPrior });
  const recentStartMs = indiaDayStart(`${recentKeys[0]}-01`).getTime();
  const newCustomers = customers.filter((c) => c.firstOrderMs >= recentStartMs && c.recentCount > 0);
  const lapsed = customers.filter((c) => c.priorCount > 0 && c.recentCount === 0).sort((a, b) => b.priorValue - a.priorValue);
  facts.push(`${count(customers.filter((c) => c.recentCount > 0).length, "customer")} ordered in ${recentRange}, versus ${customers.filter((c) => c.priorCount > 0).length} in ${priorRange}.`);
  if (newCustomers.length > 0) facts.push(`${count(newCustomers.length, "new customer")} (first-ever order in ${recentRange}) bought ${inr(newCustomers.reduce((s, c) => s + c.recentValue, 0))} in total.`);
  if (lapsed.length > 0) {
    facts.push(`${count(lapsed.length, "customer")} who bought ${inr(lapsed.reduce((s, c) => s + c.priorValue, 0))} in ${priorRange} placed no orders in ${recentRange}.`);
  }

  const movers = customers
    .map((c) => ({ c, ...perMonth(c) }))
    .filter((m) => m.recent !== m.prior)
    .sort((a, b) => Math.abs(b.recent - b.prior) - Math.abs(a.recent - a.prior));
  const decliners = movers.filter((m) => m.recent < m.prior);
  const growers = movers.filter((m) => m.recent > m.prior);
  if (growth.value < 0 && decliners.length > 0) {
    const top = decliners.slice(0, 5);
    facts.push(`The 5 customers whose monthly average fell most account for ${inr(top.reduce((s, m) => s + (m.prior - m.recent), 0))} a month of lower sales.`);
  } else if (growth.value > 0 && growers.length > 0) {
    const top = growers.slice(0, 5);
    facts.push(`The 5 customers whose monthly average rose most account for ${inr(top.reduce((s, m) => s + (m.recent - m.prior), 0))} a month of higher sales.`);
  }

  const monthRow = (m: { monthKey: string; revenue: number; orderCount: number }, group: string): KpiTableRow => ({
    cells: { month: monthLabel(m.monthKey), sales: Math.round(m.revenue), orders: m.orderCount, group },
    href: null,
  });
  const tables: KpiSupportingTable[] = [
    table(
      "months",
      "Monthly sales",
      "India calendar months. The month in progress is shown for reference only.",
      [
        { key: "month", label: "Month", format: "text" },
        { key: "sales", label: "Sales", format: "currency" },
        { key: "orders", label: "Orders", format: "number" },
        { key: "group", label: "Used as", format: "text" },
      ],
      [
        ...growth.priorMonths.map((m) => monthRow(m, "Earlier quarter")),
        ...growth.recentMonths.map((m) => monthRow(m, "Latest completed months")),
        ...(ongoing ? [monthRow({ monthKey: ongoing.monthKey, revenue: Number(ongoing.revenue), orderCount: ongoing.orderCount }, "In progress — not counted")] : []),
      ],
      nPrior + nRecent + (ongoing ? 1 : 0),
      "",
    ),
    table(
      "customers",
      "Customers driving the change",
      `Average monthly sales per customer, ${recentRange} vs ${priorRange}, sorted by the size of the change.`,
      [
        { key: "customer", label: "Customer", format: "text" },
        { key: "recent", label: `Per month, ${recentRange}`, format: "currency" },
        { key: "prior", label: `Per month, ${priorRange}`, format: "currency" },
        { key: "change", label: "Change per month", format: "currency" },
        { key: "orders", label: `Orders, ${recentRange}`, format: "number" },
      ],
      movers.slice(0, MAX_TABLE_ROWS).map((m) => ({
        cells: { customer: m.c.name, recent: Math.round(m.recent), prior: Math.round(m.prior), change: Math.round(m.recent - m.prior), orders: m.c.recentCount },
        href: accountHref(m.c.accountId),
      })),
      movers.length,
      "No customer's sales changed between the two periods.",
    ),
  ];
  const products = productTable(orders, inRecent, inPrior, recentRange, priorRange);
  if (products) tables.push(products);
  tables.push(largestOrdersTable(recentOrders, `Largest orders, ${recentRange}`, null));

  const gaps = [NO_CAUSE_GAP];
  if (!orders.some((o) => o.productId)) gaps.unshift(PRODUCT_TEXT_GAP);

  const topDown = decliners[0];
  const topUp = growers[0];
  const summary = `Average monthly sales ${growth.value >= 0 ? "rose" : "fell"} from ${inr(growth.priorAvg)} (${priorRange}) to ${inr(growth.recentAvg)} (${recentRange}), so sales growth is ${growth.value}%.${
    ongoing ? ` ${monthLabel(ongoing.monthKey)} is not finished and is not counted.` : ""
  }`;
  const possibleReasons: string[] = [];
  if (ordersChange !== null && Math.abs(ordersChange) >= 5) {
    possibleReasons.push(`The number of orders per month ${ordersChange < 0 ? "fell" : "rose"} ${Math.abs(ordersChange)}%, so the change may come more from how often customers order than from order size.`);
  }
  if (topDown) {
    possibleReasons.push(customerDeclineReason({ name: topDown.c.name, recentCount: topDown.c.recentCount, recentValue: topDown.recent, priorValue: topDown.prior, recentLabel: `in ${recentRange}`, priorLabel: priorRange, perMonth: true }));
  }
  if (lapsed.length > 0) possibleReasons.push(`${count(lapsed.length, "customer")} from ${priorRange} ${lapsed.length === 1 ? "has" : "have"} not reordered, which may mean paused or lost accounts.`);
  if (topUp) possibleReasons.push(`${topUp.c.name} is buying ${inr(topUp.recent - topUp.prior)} a month more than in ${priorRange}.`);
  const recommendations: string[] = [];
  if (lapsed.length > 0) recommendations.push(`Reconnect with customers who stopped ordering, starting with ${lapsed[0].name} (${inr(lapsed[0].priorValue)} in ${priorRange}).`);
  if (topDown) recommendations.push(`Ask ${topDown.c.name} what changed in their ordering.`);
  if (newCustomers.length > 0) recommendations.push(`Follow up with the ${count(newCustomers.length, "new customer")} from ${recentRange} to turn first orders into repeat business.`);
  if (recommendations.length === 0) recommendations.push("Review the customer table below for the biggest changes between the two periods.");

  return {
    dto: {
      kpi: "sales-growth",
      title,
      generatedAt: now.toISOString(),
      dataAsOf: now.toISOString(),
      comparisonLabel: `${recentRange} vs ${priorRange} (completed months only)`,
      current: { label: `Average monthly sales, ${recentRange}`, value: String(Math.round(growth.recentAvg)), format: "currency" },
      previous: { label: `Average monthly sales, ${priorRange}`, value: String(Math.round(growth.priorAvg)), format: "currency" },
      previousUnavailableReason: null,
      changePct: growth.value,
      direction: growth.value > 0 ? "increased" : growth.value < 0 ? "decreased" : "unchanged",
      calculation: {
        formula: `Sales growth = (average monthly sales of the completed months of the latest quarter − average monthly sales of the full quarter before) ÷ the earlier average × 100. A month still in progress is never counted. ${SALE_DATE_BASIS}`,
        steps: [
          ...growth.priorMonths.map((m) => ({ label: monthLabel(m.monthKey), value: String(Math.round(m.revenue)), format: "currency" as const })),
          { label: `Average, ${priorRange} (÷ ${nPrior})`, value: String(Math.round(growth.priorAvg)), format: "currency" },
          ...growth.recentMonths.map((m) => ({ label: monthLabel(m.monthKey), value: String(Math.round(m.revenue)), format: "currency" as const })),
          { label: `Average, ${recentRange} (÷ ${nRecent})`, value: String(Math.round(growth.recentAvg)), format: "currency" },
          { label: "Sales growth", value: String(growth.value), format: "percent" },
        ],
      },
      verifiedFacts: facts,
      explanation: { method: "RULE_BASED", summary, possibleReasons, recommendations },
      evidenceGaps: gaps,
      warnings: [],
      tables,
      links,
      dataSources: SALES_SOURCES,
    },
    aiEligible: true,
  };
}

/* -------------------------------------------------------------------------
 * Month to date — this month so far vs the same days of last month, plus a
 * read-only check of both periods against the FMS sheet itself.
 * ---------------------------------------------------------------------- */

export type SheetCheck = { status: "ok"; current: SheetReconciliation; previous: SheetReconciliation } | { status: "unavailable"; message: string };

function dayRangeLabel(from: string, to: string): string {
  return from === to ? istDate(indiaDayStart(to)) : `${Number(from.slice(8, 10))}–${istDate(indiaDayStart(to))}`;
}

/** Plain-language findings from one period's sheet check: facts for what matches, warnings for what's missing or wrong. */
export function sheetFindings(label: string, r: SheetReconciliation): { facts: string[]; warnings: string[] } {
  const facts: string[] = [];
  const warnings: string[] = [];
  const clean = r.rejected.length + r.notYetSynced.length + r.amountDifferences.length + r.notInSheet.length + r.duplicateBillNos.length === 0;
  facts.push(
    `FMS sheet check for ${label}: the sheet's Bill Amount column adds up to ${inr(r.sheetAmountTotal)}; the dashboard counts ${inr(r.databaseTotal)} from ${count(r.databaseOrders, "order")}${clean && Math.round(r.sheetAmountTotal) === Math.round(r.databaseTotal) ? " — an exact match" : ""}.`,
  );
  if (r.cancelled.length > 0) facts.push(`Bill No. ${r.cancelled.join(", ")} ${r.cancelled.length === 1 ? "is" : "are"} marked CANCELLED in the sheet and correctly excluded (${label}).`);
  for (const b of r.rejected) {
    warnings.push(
      `Bill No. ${b.billNo}${b.amount !== null ? ` (${inr(b.amount)})` : ""} is in the FMS sheet for ${label} but not in the dashboard: ${b.reason}. Completing the row in the sheet lets the next sync pick it up.`,
    );
  }
  for (const b of r.notYetSynced) warnings.push(`Bill No. ${b.billNo} (${inr(b.amount)}) is in the sheet but not synced yet; the automatic sync normally adds it within a few minutes.`);
  for (const b of r.amountDifferences) warnings.push(`Bill No. ${b.billNo}: the sheet says ${inr(b.sheet)} but the dashboard holds ${inr(b.database)} (a negative adjustment row may have been applied).`);
  for (const b of r.notInSheet) warnings.push(`Bill No. ${b.billNo} (${inr(b.amount)}) is counted in the dashboard but its row is no longer in the sheet.`);
  if (r.duplicateBillNos.length > 0) warnings.push(`Bill No. ${r.duplicateBillNos.join(", ")} appear${r.duplicateBillNos.length === 1 ? "s" : ""} on more than one sheet row in ${label}; each row is counted as a separate order.`);
  if (r.adjustments.length > 0) facts.push(`${count(r.adjustments.length, "negative adjustment row")} dated in ${label}: ${r.adjustments.map((a) => `Bill No. ${a.billNo} (${inr(a.amount)})`).join(", ")}.`);
  return { facts, warnings };
}

export function explainMonthToDate(orders: ExplainOrder[], now: Date, sheet: SheetCheck | null): Built {
  const title = "Sales growth (same dates)";
  const links = [
    { label: "Detailed sales growth", href: "/sales-growth" },
    { label: "Sales records", href: "/sales" },
    { label: "FMS data", href: "/fms" },
  ];
  const sources = [...SALES_SOURCES, 'FMS Google Sheet "FMS Response" (read-only, for the sheet check)'];
  if (orders.length === 0) {
    return { dto: insufficientDTO("month-to-date", title, "currency", now, "There are no sales records on file yet, so there is nothing to compare.", links, sources), aiEligible: false };
  }

  const w = monthToDateWindows(now, latestSaleKey(orders.map((o) => o.date), now));
  const inCurrent = (o: ExplainOrder) => o.date >= w.currentRange.gte && o.date < w.currentRange.lt;
  const inPrevious = (o: ExplainOrder) => o.date >= w.previousRange.gte && o.date < w.previousRange.lt;
  const current = orders.filter(inCurrent);
  const previous = orders.filter(inPrevious);
  const todayOrders = orders.filter((o) => o.date >= w.todayRange.gte && o.date < w.todayRange.lt);
  const sum = (os: ExplainOrder[]) => os.reduce((s, o) => s + o.orderValue, 0);
  const mtd = toMonthToDateDTO(
    w,
    { sales: sum(current), orders: current.length },
    { sales: sum(previous), orders: previous.length },
    { sales: sum(todayOrders), orders: todayOrders.length },
  );
  const curLabel = dayRangeLabel(w.current.from, w.current.to);
  const prevLabel = dayRangeLabel(w.previous.from, w.previous.to);
  const curSales = sum(current);
  const prevSales = sum(previous);
  const diff = curSales - prevSales;

  const facts: string[] = [
    `${curLabel}: ${inr(curSales)} from ${count(current.length, "order")}.`,
    `${prevLabel}: ${inr(prevSales)} from ${count(previous.length, "order")}.`,
    mtd.growthPct === null
      ? `There were no sales in ${prevLabel}, so a percentage can't be calculated; the difference is ${inr(diff)}.`
      : `Difference: ${diff >= 0 ? "+" : "−"}${inr(Math.abs(diff))} (${upDown(mtd.growthPct)}).`,
  ];
  if (current.length > 0 && previous.length > 0) {
    facts.push(`Average order value: ${inr(curSales / current.length)} in ${curLabel} vs ${inr(prevSales / previous.length)} in ${prevLabel}.`);
  }
  const customers = customerChanges(orders, inCurrent, inPrevious);
  const newCustomers = customers.filter((c) => c.firstOrderMs >= w.currentRange.gte.getTime() && c.recentCount > 0);
  const notYet = customers.filter((c) => c.priorCount > 0 && c.recentCount === 0).sort((a, b) => b.priorValue - a.priorValue);
  facts.push(`${count(customers.filter((c) => c.recentCount > 0).length, "customer")} ordered in ${curLabel}, versus ${customers.filter((c) => c.priorCount > 0).length} in ${prevLabel}.`);
  if (newCustomers.length > 0) facts.push(`${count(newCustomers.length, "customer")} placed their first-ever order this month, worth ${inr(newCustomers.reduce((s, c) => s + c.recentValue, 0))}.`);
  if (notYet.length > 0) {
    facts.push(`${count(notYet.length, "customer")} who ordered in ${prevLabel} (${inr(notYet.reduce((s, c) => s + c.priorValue, 0))}) ${notYet.length === 1 ? "hasn't" : "haven't"} ordered yet this month.`);
  }

  const warnings: string[] = [];
  facts.push(
    w.includesToday
      ? `The period runs to today (${istDate(now)}), which isn't over: today's ${inr(sum(todayOrders))} from ${count(todayOrders.length, "order")} so far is included and will grow as more of today's sales sync.`
      : `The latest sale on file is dated ${dayRangeLabel(w.current.to, w.current.to)}, so the comparison runs to that date; it moves forward automatically as newer FMS sales sync.`,
  );
  if (w.includesToday) warnings.push(`Today is still in progress, while ${dayRangeLabel(w.previous.to, w.previous.to)} last month is a full day, so growth can look lower until today's sales are all in.`);
  if (w.previousDayCount !== w.dayCount) {
    warnings.push(`Last month has only ${w.previousDayCount} days, so ${w.dayCount} days of this month are compared with ${w.previousDayCount} days of last month.`);
  }
  if (sheet?.status === "ok") {
    for (const [label, r] of [
      [curLabel, sheet.current],
      [prevLabel, sheet.previous],
    ] as const) {
      const f = sheetFindings(label, r);
      facts.push(...f.facts);
      warnings.push(...f.warnings);
    }
  } else if (sheet?.status === "unavailable") {
    warnings.push("The FMS sheet couldn't be read to double-check these totals (details are in the server log); the figures come from the last synced records.");
  }

  // Day-by-day, same day numbers side by side.
  const dayTotals = (os: ExplainOrder[]) => {
    const m = new Map<number, number>();
    for (const o of os) {
      const d = Number(indiaDateKey(o.date).slice(8, 10));
      m.set(d, (m.get(d) ?? 0) + o.orderValue);
    }
    return m;
  };
  const curDays = dayTotals(current);
  const prevDays = dayTotals(previous);
  const curMonth = monthLabel(w.current.from.slice(0, 7));
  const prevMonth = monthLabel(w.previous.from.slice(0, 7));
  const movers = customers.filter((c) => c.recentValue !== c.priorValue).sort((a, b) => Math.abs(b.recentValue - b.priorValue) - Math.abs(a.recentValue - a.priorValue));

  const tables: KpiSupportingTable[] = [
    table(
      "days",
      "Day by day",
      null,
      [
        { key: "day", label: "Day", format: "number" },
        { key: "previous", label: prevMonth, format: "currency" },
        { key: "current", label: curMonth, format: "currency" },
        { key: "change", label: "Change", format: "currency" },
      ],
      Array.from({ length: w.dayCount }, (_, i) => i + 1).map((d) => {
        const p = d <= w.previousDayCount ? Math.round(prevDays.get(d) ?? 0) : null;
        const c = Math.round(curDays.get(d) ?? 0);
        return { cells: { day: d, previous: p, current: c, change: p === null ? null : c - p }, href: null };
      }),
      w.dayCount,
      "",
    ),
    table(
      "customers",
      "Customers driving the change",
      `Sales per customer, ${curLabel} vs ${prevLabel}.`,
      [
        { key: "customer", label: "Customer", format: "text" },
        { key: "recent", label: curLabel, format: "currency" },
        { key: "prior", label: prevLabel, format: "currency" },
        { key: "change", label: "Change", format: "currency" },
        { key: "orders", label: "Orders this month", format: "number" },
      ],
      movers.slice(0, MAX_TABLE_ROWS).map((c) => ({
        cells: { customer: c.name, recent: Math.round(c.recentValue), prior: Math.round(c.priorValue), change: Math.round(c.recentValue - c.priorValue), orders: c.recentCount },
        href: accountHref(c.accountId),
      })),
      movers.length,
      "No customer's sales changed between the two periods.",
    ),
    largestOrdersTable(current, `Largest orders, ${curLabel}`, null),
  ];
  const productBills = productTextTable(current, previous, curLabel, prevLabel);
  if (productBills) tables.splice(2, 0, productBills);

  const topUp = movers.find((c) => c.recentValue > c.priorValue);
  const topDown = movers.find((c) => c.recentValue < c.priorValue);
  const summary = `${curLabel} sales are ${inr(curSales)}, ${mtd.growthPct === null ? "with no sales in the same days last month to compare against" : `${upDown(mtd.growthPct)} on ${prevLabel} (${inr(prevSales)})`}.${w.includesToday ? " Today is included and still in progress." : ""}`;
  const possibleReasons: string[] = [];
  if (topUp) possibleReasons.push(`${topUp.name} bought ${inr(topUp.recentValue - topUp.priorValue)} more than in the same days last month, which may reflect a larger requirement or timing of their order.`);
  if (topDown) {
    const reason = customerDeclineReason({ name: topDown.name, recentCount: topDown.recentCount, recentValue: topDown.recentValue, priorValue: topDown.priorValue, recentLabel: "this month", recentPeriod: curLabel, priorLabel: prevLabel });
    // Also a verified fact, so an AI-written explanation sees the customer's real order status.
    facts.push(reason);
    possibleReasons.push(reason);
  }
  if (current.length !== previous.length) possibleReasons.push(`There were ${current.length > previous.length ? "more" : "fewer"} orders (${current.length} vs ${previous.length}); a few days is a short window, so the timing of individual orders can move this figure.`);
  const recommendations: string[] = [];
  if (notYet.length > 0) recommendations.push(`Call customers who ordered by this date last month but not yet this month, starting with ${notYet[0].name} (${inr(notYet[0].priorValue)} last month).`);
  if (warnings.some((x) => x.includes("not in the dashboard"))) recommendations.push("Complete the FMS sheet rows flagged above so their bills are counted.");
  recommendations.push("Compare again at month end — a few days of sales is an early signal, not a trend.");

  return {
    dto: {
      kpi: "month-to-date",
      title,
      generatedAt: now.toISOString(),
      dataAsOf: sheet?.status === "ok" ? sheet.current.sheetFetchedAt : now.toISOString(),
      comparisonLabel: `${curLabel} vs ${prevLabel} (${w.dayCount === w.previousDayCount ? `same ${count(w.dayCount, "day")}` : `${w.dayCount} vs ${w.previousDayCount} days`})`,
      current: { label: `Sales, ${curLabel}`, value: mtd.current.sales, format: "currency" },
      previous: { label: `Sales, ${prevLabel}`, value: mtd.previous.sales, format: "currency" },
      previousUnavailableReason: null,
      changePct: mtd.growthPct,
      direction: directionOf(curSales, prevSales),
      calculation: {
        formula: `Growth = (sales from the 1st of this month to the latest sale date − sales over the same calendar dates of last month) ÷ last month's figure × 100. The dates are chosen automatically from the synced FMS records, never past today. ${SALE_DATE_BASIS}`,
        steps: [
          { label: `Sales, ${curLabel}`, value: mtd.current.sales, format: "currency" },
          { label: `Orders, ${curLabel}`, value: String(current.length), format: "number" },
          { label: `Sales, ${prevLabel}`, value: mtd.previous.sales, format: "currency" },
          { label: `Orders, ${prevLabel}`, value: String(previous.length), format: "number" },
          { label: "Difference", value: mtd.difference, format: "currency" },
          { label: "Growth", value: mtd.growthPct === null ? "Not computable (no sales last month)" : String(mtd.growthPct), format: mtd.growthPct === null ? "text" : "percent" },
        ],
      },
      verifiedFacts: facts,
      explanation: { method: "RULE_BASED", summary, possibleReasons, recommendations },
      evidenceGaps: [NO_CAUSE_GAP],
      warnings,
      tables,
      links,
      dataSources: sources,
    },
    aiEligible: true,
  };
}

/* -------------------------------------------------------------------------
 * Active distributors / Products — current counts. The app stores only each
 * row's current status, so an earlier count can't be reconstructed.
 * ---------------------------------------------------------------------- */

export function explainActiveDistributors(distributors: any[], orders: ExplainOrder[], now: Date): Built {
  const w = kpiWindows(now);
  const links = [{ label: "Distributors", href: "/distributors" }];
  const sources = ["Distributor records in the app database", ...SALES_SOURCES];
  const active = distributors.filter((d) => d.status === "ACTIVE");
  const byStatus = new Map<string, number>();
  for (const d of distributors) byStatus.set(d.status, (byStatus.get(d.status) ?? 0) + 1);
  const linkedOrders = orders.filter((o) => o.distributorId).length;
  const onboardedRecent = active.filter((d) => d.onboardedAt && w.inRecent(new Date(d.onboardedAt)));
  const addedRecent = distributors.filter((d) => w.inRecent(new Date(d.createdAt)));

  const facts: string[] = [
    distributors.length === 0
      ? "No distributors have been added to the app yet."
      : `${count(active.length, "distributor")} ${active.length === 1 ? "has" : "have"} status Active, out of ${distributors.length} on file (${[...byStatus.entries()].map(([s, n]) => `${s.toLowerCase()}: ${n}`).join(", ")}).`,
  ];
  if (distributors.length > 0) {
    facts.push(
      onboardedRecent.length > 0
        ? `${count(onboardedRecent.length, "active distributor")} ${onboardedRecent.length === 1 ? "was" : "were"} onboarded in the last 30 days: ${onboardedRecent.map((d) => d.name).join(", ")}.`
        : "No active distributor was onboarded in the last 30 days.",
    );
    facts.push(`${count(addedRecent.length, "distributor")} ${addedRecent.length === 1 ? "was" : "were"} added to the app in the last 30 days.`);
  }
  facts.push(`${linkedOrders.toLocaleString("en-IN")} of ${orders.length.toLocaleString("en-IN")} orders on file are linked to a distributor.`);

  const gaps = ["The app keeps only each distributor's current status, not a history of status changes, so the number active 30 days ago can't be reconstructed."];
  if (linkedOrders === 0 && orders.length > 0) gaps.push("No orders are linked to a distributor (orders synced from FMS carry no distributor), so distributor sales can't be measured.");

  const perDistributor = (id: string, inWindow: (d: Date) => boolean) => {
    const own = orders.filter((o) => o.distributorId === id && inWindow(o.date));
    return { count: own.length, value: own.reduce((s, o) => s + o.orderValue, 0) };
  };
  const rows = active.map((d) => ({ d, recent: perDistributor(d.id, w.inRecent), prior: perDistributor(d.id, w.inPrior) })).sort((a, b) => b.recent.value - a.recent.value);
  const idle = linkedOrders > 0 ? rows.filter((r) => r.recent.count === 0) : [];
  if (idle.length > 0) facts.push(`${count(idle.length, "active distributor")} had no orders in the last 30 days.`);

  const tables = [
    table(
      "active-distributors",
      "Active distributors",
      null,
      [
        { key: "name", label: "Distributor", format: "text" },
        { key: "onboarded", label: "Onboarded", format: "date" },
        { key: "orders", label: "Orders (last 30 days)", format: "number" },
        { key: "recent", label: "Sales (last 30 days)", format: "currency" },
        { key: "prior", label: "Sales (previous 30 days)", format: "currency" },
      ],
      rows.slice(0, MAX_TABLE_ROWS).map((r) => ({
        cells: { name: r.d.name, onboarded: r.d.onboardedAt ? istDate(new Date(r.d.onboardedAt)) : null, orders: r.recent.count, recent: Math.round(r.recent.value), prior: Math.round(r.prior.value) },
        href: "/distributors",
      })),
      rows.length,
      "No distributor has status Active.",
    ),
  ];

  const recommendations =
    distributors.length === 0
      ? ["Add your distributors on the Distributors page and set their status, so this KPI can be tracked."]
      : [
          ...(idle.length > 0 ? [`Follow up with the ${count(idle.length, "active distributor")} that placed no orders in the last 30 days.`] : []),
          ...(linkedOrders === 0 ? ["Link orders to distributors so their sales can be measured and compared."] : []),
          "Keep distributor statuses up to date so this count stays accurate.",
        ];

  return {
    dto: {
      kpi: "active-distributors",
      title: "Active distributors",
      generatedAt: now.toISOString(),
      dataAsOf: now.toISOString(),
      comparisonLabel: null,
      current: { label: "Active distributors now", value: String(active.length), format: "number" },
      previous: { label: "Active distributors 30 days ago", value: null, format: "number" },
      previousUnavailableReason: gaps[0],
      changePct: null,
      direction: "unknown",
      calculation: {
        formula: 'Active distributors = number of distributors whose status is "Active".',
        steps: [
          { label: "Distributors on file", value: String(distributors.length), format: "number" },
          { label: "With status Active", value: String(active.length), format: "number" },
        ],
      },
      verifiedFacts: facts,
      explanation: {
        method: "RULE_BASED",
        summary: `${count(active.length, "distributor")} ${active.length === 1 ? "is" : "are"} active. The app doesn't keep a history of status changes, so it can't say whether this went up or down.`,
        possibleReasons: [],
        recommendations,
      },
      evidenceGaps: gaps,
      warnings: [],
      tables,
      links,
      dataSources: sources,
    },
    aiEligible: distributors.length > 0,
  };
}

export function explainProducts(products: any[], orders: ExplainOrder[], now: Date): Built {
  const w = kpiWindows(now);
  const links = [{ label: "Products", href: "/products" }];
  const sources = ["Product catalog in the app database", ...SALES_SOURCES];
  const active = products.filter((p) => p.isActive);
  const inactive = products.length - active.length;
  const addedRecent = active.filter((p) => w.inRecent(new Date(p.createdAt)));
  const linkedOrders = orders.filter((o) => o.productId).length;

  const facts: string[] = [
    products.length === 0
      ? "No products have been added to the catalog yet."
      : `${count(active.length, "product")} ${active.length === 1 ? "is" : "are"} active in the catalog; ${inactive} ${inactive === 1 ? "is" : "are"} inactive.`,
  ];
  if (products.length > 0) {
    facts.push(
      addedRecent.length > 0
        ? `${count(addedRecent.length, "active product")} ${addedRecent.length === 1 ? "was" : "were"} added in the last 30 days: ${addedRecent.map((p) => p.name).join(", ")}.`
        : "No active product was added in the last 30 days.",
    );
  }
  facts.push(`${linkedOrders.toLocaleString("en-IN")} of ${orders.length.toLocaleString("en-IN")} orders on file are linked to a catalog product.`);

  const gaps = ["The app keeps only each product's current active/inactive flag, not a history of changes, so the number active 30 days ago can't be reconstructed."];
  if (linkedOrders === 0 && orders.length > 0) gaps.push(PRODUCT_TEXT_GAP);

  const perProduct = (id: string) => {
    const own = orders.filter((o) => o.productId === id && w.inRecent(o.date));
    return { count: own.length, value: own.reduce((s, o) => s + o.orderValue, 0) };
  };
  const rows = active.map((p) => ({ p, recent: perProduct(p.id) })).sort((a, b) => b.recent.value - a.recent.value);
  const unsold = linkedOrders > 0 ? rows.filter((r) => r.recent.count === 0) : [];
  if (unsold.length > 0) facts.push(`${count(unsold.length, "active product")} had no orders in the last 30 days.`);

  return {
    dto: {
      kpi: "products",
      title: "Products",
      generatedAt: now.toISOString(),
      dataAsOf: now.toISOString(),
      comparisonLabel: null,
      current: { label: "Active products now", value: String(active.length), format: "number" },
      previous: { label: "Active products 30 days ago", value: null, format: "number" },
      previousUnavailableReason: gaps[0],
      changePct: null,
      direction: "unknown",
      calculation: {
        formula: "Products = number of catalog products marked active.",
        steps: [
          { label: "Products in catalog", value: String(products.length), format: "number" },
          { label: "Marked active", value: String(active.length), format: "number" },
        ],
      },
      verifiedFacts: facts,
      explanation: {
        method: "RULE_BASED",
        summary: `${count(active.length, "product")} ${active.length === 1 ? "is" : "are"} active in the catalog. The app doesn't keep a history of activations, so it can't say whether this went up or down.`,
        possibleReasons: [],
        recommendations:
          products.length === 0 || active.length === 0
            ? ["Add your products to the catalog and mark the ones you sell as active."]
            : [
                ...(unsold.length > 0 ? [`Review the ${count(unsold.length, "active product")} with no orders in the last 30 days.`] : []),
                "Keep the catalog's active flags current so this count reflects what you actually sell.",
              ],
      },
      evidenceGaps: gaps,
      warnings: [],
      tables: [
        table(
          "active-products",
          "Active products",
          null,
          [
            { key: "name", label: "Product", format: "text" },
            { key: "sku", label: "SKU", format: "text" },
            { key: "added", label: "Added", format: "date" },
            { key: "orders", label: "Orders (last 30 days)", format: "number" },
            { key: "sales", label: "Sales (last 30 days)", format: "currency" },
          ],
          rows.slice(0, MAX_TABLE_ROWS).map((r) => ({
            cells: { name: r.p.name, sku: r.p.sku, added: istDate(new Date(r.p.createdAt)), orders: r.recent.count, sales: Math.round(r.recent.value) },
            href: "/products",
          })),
          rows.length,
          "No product is marked active.",
        ),
      ],
      links,
      dataSources: sources,
    },
    aiEligible: active.length > 0,
  };
}

/* -------------------------------------------------------------------------
 * Overdue bills — straight from overdue.service.ts's loadOverdue, the same
 * data and totals the Overdue Payments view shows.
 * ---------------------------------------------------------------------- */

const OVERDUE_LINKS = [{ label: "Overdue payments", href: "/opportunities/overdue" }];
const OVERDUE_SOURCES = ['FMS Google Sheet "Account_Process" (read-only, via the cached FMS client)', 'FMS Google Sheet "Customer_Database" for customer codes', "Synced FMS orders in the app database, to link bills to customers"];
const OVERDUE_NO_HISTORY =
  "The FMS payment sheet holds each bill's current balance only, not past balances, so the overdue total 30 days ago can't be reconstructed exactly. The age breakdown shows how much became overdue recently.";

export function explainOverdueNotConfigured(now: Date): Built {
  const reason = "The FMS integration is not configured on this server, so payment data can't be read.";
  return { dto: insufficientDTO("overdue-bills", "Overdue bills", "currency", now, reason, OVERDUE_LINKS, OVERDUE_SOURCES), aiEligible: false };
}

const AGE_BUCKETS: OverdueAgeBucket[] = ["1-30", "31-60", "61-90", "90+"];

export function explainOverdueBills(loaded: Extract<LoadOverdueResult, { status: "ok" }>, now: Date): Built {
  const { built, names, bills: parsedBills, asOfDate } = loaded;
  const followUp = new Map(parsedBills.map((b) => [`${b.billNo}|${b.billDate}`, b]));
  const paise = (v: string | null) => (v ? Math.round(Number(v) * 100) : 0);
  /** The sheet writes "---" in follow-up cells that have never been filled in. */
  const recorded = (v: string | undefined) => (v && !/^-+$/.test(v.trim()) ? v.trim() : null);

  const accounts = built.accounts
    .map((a) => ({ ...a, name: names.get(a.accountId) ?? "(unknown account)", amountPaise: paise(a.overdueAmount) }))
    .sort((a, b) => b.amountPaise - a.amountPaise);
  const bills = accounts.flatMap((a) =>
    a.overdueBills.map((b) => ({ ...b, accountId: a.accountId, accountName: a.name, balancePaise: paise(b.balanceDue), parsed: followUp.get(`${b.billNo}|${b.billDate}`) })),
  );
  const totalPaise = bills.reduce((s, b) => s + b.balancePaise, 0);
  const total = totalPaise / 100;

  if (bills.length === 0) {
    const reason = "No bill in the FMS payment sheet is currently marked Overdue for a linked customer.";
    const dto = insufficientDTO("overdue-bills", "Overdue bills", "currency", now, reason, OVERDUE_LINKS, OVERDUE_SOURCES);
    dto.current.value = "0";
    dto.dataAsOf = loaded.fetchedAt;
    if (built.unlinked.bills > 0) dto.verifiedFacts.push(`${count(built.unlinked.bills, "overdue bill")} worth ${inr(built.unlinked.amountPaise / 100)} could not be matched to a customer account.`);
    return { dto, aiEligible: false };
  }

  const buckets = AGE_BUCKETS.map((bucket) => {
    const inBucket = bills.filter((b) => ageBucketOf(b.daysOverdue) === bucket);
    return { bucket, count: inBucket.length, amount: inBucket.reduce((s, b) => s + b.balancePaise, 0) / 100 };
  });
  const unknownAge = bills.filter((b) => ageBucketOf(b.daysOverdue) === null);
  const recent = buckets[0];
  const oldest = buckets[3];
  const partiallyPaid = bills.filter((b) => b.paidAmount !== null && Number(b.paidAmount) > 0);
  const noFollowUp = bills.filter((b) => !recorded(b.parsed?.lastFollowUpDate));
  const top5Paise = accounts.slice(0, 5).reduce((s, a) => s + a.amountPaise, 0);
  const oldestBill = [...bills].sort((a, b) => (b.daysOverdue ?? -1) - (a.daysOverdue ?? -1))[0];
  const share = (p: number) => round1((p / totalPaise) * 100);

  const facts: string[] = [
    `${inr(total)} is overdue across ${count(bills.length, "bill")} from ${count(accounts.length, "customer")}, as of ${asOfDate}.`,
    `${count(recent.count, "bill")} worth ${inr(recent.amount)} (${share(recent.amount * 100)}%) fell due in the last 30 days.`,
    `${count(oldest.count, "bill")} worth ${inr(oldest.amount)} (${share(oldest.amount * 100)}%) ${oldest.count === 1 ? "is" : "are"} more than 90 days overdue.`,
    `The 5 customers with the most overdue hold ${inr(top5Paise / 100)} (${share(top5Paise)}% of the total); the largest is ${accounts[0].name} with ${inr(accounts[0].amountPaise / 100)}.`,
  ];
  if (oldestBill?.daysOverdue !== null && oldestBill?.daysOverdue !== undefined) {
    facts.push(`The oldest overdue bill is Bill No. ${oldestBill.billNo} (${oldestBill.accountName}), ${oldestBill.daysOverdue} days past its due date.`);
  }
  if (partiallyPaid.length > 0) facts.push(`${count(partiallyPaid.length, "overdue bill")} ${partiallyPaid.length === 1 ? "has" : "have"} been partly paid; only the remaining balance is counted.`);
  facts.push(
    noFollowUp.length > 0
      ? `${count(noFollowUp.length, "overdue bill")} worth ${inr(noFollowUp.reduce((s, b) => s + b.balancePaise, 0) / 100)} ${noFollowUp.length === 1 ? "has" : "have"} no follow-up recorded in the sheet.`
      : "Every overdue bill has at least one follow-up recorded in the sheet.",
  );
  if (built.unlinked.bills > 0) {
    facts.push(`${count(built.unlinked.bills, "further overdue bill")} worth ${inr(built.unlinked.amountPaise / 100)} could not be matched to a customer account and ${built.unlinked.bills === 1 ? "is" : "are"} not included in the card total.`);
  }

  const gaps = [OVERDUE_NO_HISTORY, "The sheet records follow-ups but not the customer's reason for not paying, so the cause of each delay is not known."];
  if (unknownAge.length > 0) gaps.push(`${count(unknownAge.length, "bill")} ${unknownAge.length === 1 ? "has" : "have"} a due date the system couldn't read, so ${unknownAge.length === 1 ? "its" : "their"} age is unknown.`);
  if (loaded.sheetRowCount >= 10_000) gaps.push("The sheet read hit its row limit, so later bills may be missing.");

  const tables: KpiSupportingTable[] = [
    table(
      "age",
      "How long bills have been overdue",
      null,
      [
        { key: "bucket", label: "Days overdue", format: "text" },
        { key: "bills", label: "Bills", format: "number" },
        { key: "amount", label: "Balance due", format: "currency" },
        { key: "share", label: "Share", format: "percent" },
      ],
      buckets.map((b) => ({ cells: { bucket: b.bucket, bills: b.count, amount: Math.round(b.amount), share: share(b.amount * 100) }, href: null })),
      buckets.length,
      "",
    ),
    table(
      "accounts",
      "Customers with overdue bills",
      "Sorted by overdue amount.",
      [
        { key: "customer", label: "Customer", format: "text" },
        { key: "code", label: "Code", format: "text" },
        { key: "bills", label: "Overdue bills", format: "number" },
        { key: "overdue", label: "Overdue", format: "currency" },
        { key: "outstanding", label: "Total outstanding", format: "currency" },
        { key: "days", label: "Oldest (days)", format: "number" },
      ],
      accounts.slice(0, MAX_OVERDUE_ACCOUNT_ROWS).map((a) => ({
        cells: { customer: a.name, code: a.customerCode, bills: a.overdueBills.length, overdue: a.overdueAmount, outstanding: a.totalOutstanding, days: a.daysOverdue },
        href: `/opportunities/overdue/${encodeURIComponent(a.accountId)}`,
      })),
      accounts.length,
      "",
    ),
    table(
      "bills",
      "Overdue bills",
      "Largest balances first.",
      [
        { key: "billNo", label: "Bill No.", format: "text" },
        { key: "customer", label: "Customer", format: "text" },
        { key: "billDate", label: "Bill date", format: "date" },
        { key: "dueDate", label: "Due date", format: "date" },
        { key: "days", label: "Days overdue", format: "number" },
        { key: "billAmount", label: "Bill amount", format: "currency" },
        { key: "balance", label: "Balance due", format: "currency" },
        { key: "followUp", label: "Last follow-up", format: "text" },
      ],
      [...bills]
        .sort((a, b) => b.balancePaise - a.balancePaise)
        .slice(0, MAX_OVERDUE_BILL_ROWS)
        .map((b) => ({
          cells: {
            billNo: b.billNo,
            customer: b.accountName,
            billDate: b.billDate.slice(0, 10),
            dueDate: b.dueDate.slice(0, 10),
            days: b.daysOverdue,
            billAmount: b.billAmount || null,
            balance: b.balanceDue,
            followUp: [recorded(b.parsed?.lastFollowUpDate)?.slice(0, 10), recorded(b.parsed?.lastFollowUpStage)].filter(Boolean).join(" · ") || null,
          },
          href: `/opportunities/overdue/bills/${encodeURIComponent(b.billNo)}?account=${encodeURIComponent(b.accountId)}`,
        })),
      bills.length,
      "",
    ),
  ];

  const possibleReasons: string[] = [];
  if (noFollowUp.length > 0) possibleReasons.push(`${count(noFollowUp.length, "overdue bill")} ${noFollowUp.length === 1 ? "has" : "have"} no follow-up recorded, so some may simply not have been chased yet.`);
  if (share(top5Paise) >= 50) possibleReasons.push(`Over half of the overdue amount sits with 5 customers, so a payment problem at one of them would move this number a lot.`);
  if (recent.count > 0) possibleReasons.push(`${count(recent.count, "bill")} only became overdue in the last 30 days; some may be paid in the normal course after a reminder.`);

  return {
    dto: {
      kpi: "overdue-bills",
      title: "Overdue bills",
      generatedAt: now.toISOString(),
      dataAsOf: loaded.fetchedAt,
      comparisonLabel: null,
      current: { label: "Total overdue now", value: (totalPaise / 100).toFixed(2), format: "currency" },
      previous: { label: "Total overdue 30 days ago", value: null, format: "currency" },
      previousUnavailableReason: OVERDUE_NO_HISTORY,
      changePct: null,
      direction: "unknown",
      calculation: {
        formula:
          'Overdue = sum of "Balance Due" over every bill the FMS "Account_Process" sheet marks "Overdue" (its own "Final Status" column) that is linked to a customer account. Days overdue = days from the due date (the "Days O/S" column) to today, India time.',
        steps: [
          { label: "Overdue bills (linked to a customer)", value: String(bills.length), format: "number" },
          { label: "Customers", value: String(accounts.length), format: "number" },
          { label: "Sum of balance due", value: (totalPaise / 100).toFixed(2), format: "currency" },
          ...(built.unlinked.bills > 0 ? [{ label: "Not included: unmatched overdue bills", value: (built.unlinked.amountPaise / 100).toFixed(2), format: "currency" as const }] : []),
        ],
      },
      verifiedFacts: facts,
      explanation: {
        method: "RULE_BASED",
        summary: `${inr(total)} is overdue across ${count(bills.length, "bill")} from ${count(accounts.length, "customer")}. ${inr(recent.amount)} of it fell due in the last 30 days and ${inr(oldest.amount)} is more than 90 days overdue.`,
        possibleReasons,
        recommendations: [
          `Start with ${accounts[0].name}, who owes the most overdue (${inr(accounts[0].amountPaise / 100)}).`,
          ...(oldest.count > 0 ? [`Escalate the ${count(oldest.count, "bill")} more than 90 days overdue.`] : []),
          ...(noFollowUp.length > 0 ? [`Send reminders for the ${count(noFollowUp.length, "bill")} with no follow-up recorded, and log each follow-up in the sheet.`] : []),
        ],
      },
      evidenceGaps: gaps,
      warnings: [],
      tables,
      links: OVERDUE_LINKS,
      dataSources: OVERDUE_SOURCES,
    },
    aiEligible: true,
  };
}

/* -------------------------------------------------------------------------
 * AI narration — one call per explanation, validated, one retry, then the
 * rule-based narrative. Never a silent failure, never a fallback labelled AI.
 * ---------------------------------------------------------------------- */

export function toPromptEvidence(dto: KpiExplanationDTO): KpiExplanationEvidence {
  const supportingLines = dto.tables.flatMap((t) =>
    t.rows.slice(0, MAX_PROMPT_ROWS_PER_TABLE).map((r) => `${t.title} — ${t.columns.map((c) => `${c.label}: ${formatCell(r.cells[c.key] ?? null, c.format)}`).join("; ")}`),
  );
  return {
    kpiTitle: dto.title,
    currentLine: `${dto.current.label}: ${formatFigure(dto.current)}`,
    previousLine: dto.previous.value === null ? `not available — ${dto.previousUnavailableReason ?? ""}` : `${dto.previous.label}: ${formatFigure(dto.previous)}`,
    changeLine: dto.changePct === null ? "not available" : `${dto.changePct}% (${dto.direction})`,
    calculation: [dto.calculation.formula, ...dto.calculation.steps.map((s) => `${s.label} = ${formatCell(s.value, s.format)}`)].join(" | "),
    verifiedFacts: dto.verifiedFacts,
    evidenceGaps: [...dto.warnings, ...dto.evidenceGaps],
    supportingLines,
  };
}

export async function narrateKpi(aiProvider: AIProvider, dto: KpiExplanationDTO): Promise<KpiExplanationNarrative> {
  const prompt = buildKpiExplanationPrompt(toPromptEvidence(dto));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const completion = await aiProvider.generateCompletion(prompt, { maxTokens: KPI_AI_MAX_TOKENS, temperature: 0.2 });
      const parsed = parseAIKpiExplanation(completion.content, prompt);
      if (parsed) return { method: "AI", ...parsed };
    } catch {
      // fall through to retry / rule-based narrative
    }
  }
  return dto.explanation;
}

/* -------------------------------------------------------------------------
 * Entry point + short-lived per-company cache, so re-opening a card doesn't
 * re-query or re-call the AI.
 * ---------------------------------------------------------------------- */

const cache = new Map<string, { dto: KpiExplanationDTO; expiresAtMs: number }>();
const inFlight = new Map<string, Promise<KpiExplanationDTO>>();

/** Test-only: resets the module-level cache between test cases. */
export function clearKpiExplanationCache(): void {
  cache.clear();
  inFlight.clear();
}

export interface GetKpiExplanationParams {
  companyId: string;
  kpi: KpiKey;
  now?: Date;
  /** Reads the FMS payment data for "overdue-bills"; null when FMS isn't configured. */
  loadOverdue?: (() => Promise<LoadOverdueResult>) | null;
  /** Reads the FMS "FMS Response" sheet (read-only) for the month-to-date check; null when FMS isn't configured. */
  loadSheet?: (() => Promise<LoadSheetResult>) | null;
}

export type LoadSheetResult = { status: "ok"; rows: FmsRawRow[]; fetchedAt: string } | { status: "error"; message: string };

/** Checks both month-to-date periods against the sheet; never throws — a failed read becomes a warning. */
export async function checkSheet(loadSheet: GetKpiExplanationParams["loadSheet"], orders: ExplainOrder[], now: Date): Promise<SheetCheck | null> {
  if (!loadSheet) return null;
  let loaded: LoadSheetResult;
  try {
    loaded = await loadSheet();
  } catch (err) {
    logUpstreamFailure("FMS sheet read threw (KPI cross-check)", err);
    loaded = { status: "error", message: FMS_UNAVAILABLE_PUBLIC };
  }
  if (loaded.status !== "ok") return { status: "unavailable", message: loaded.message };
  const w = monthToDateWindows(now, latestSaleKey(orders.map((o) => o.date), now));
  const recordsIn = (r: { gte: Date; lt: Date }) =>
    orders.filter((o) => o.date >= r.gte && o.date < r.lt).map((o) => ({ externalRef: o.externalRef, billNo: o.billNo, orderValue: o.orderValue }));
  return {
    status: "ok",
    current: reconcileSheetRange(loaded.rows, recordsIn(w.currentRange), w.current, loaded.fetchedAt),
    previous: reconcileSheetRange(loaded.rows, recordsIn(w.previousRange), w.previous, loaded.fetchedAt),
  };
}

export class KpiUpstreamError extends Error {
  constructor(
    message: string,
    readonly details: unknown,
  ) {
    super(message);
  }
}

export async function loadOrders(deps: KpiExplanationPrismaDeps, companyId: string): Promise<ExplainOrder[]> {
  const rows = await deps.salesRecord.findMany({
    where: { companyId, cancelledAt: null },
    select: {
      date: true,
      orderValue: true,
      customerName: true,
      accountId: true,
      productId: true,
      distributorId: true,
      metadata: true,
      externalRef: true,
      account: { select: { name: true } },
      product: { select: { name: true } },
    },
  });
  return rows.map(toExplainOrder);
}

async function build(deps: KpiExplanationPrismaDeps, params: GetKpiExplanationParams, now: Date): Promise<Built> {
  const { companyId, kpi } = params;
  switch (kpi) {
    case "total-sales":
    case "orders": {
      const w = kpiWindows(now);
      const [orders, cancelledRecent] = await Promise.all([
        loadOrders(deps, companyId),
        deps.salesRecord.count({ where: { companyId, cancelledAt: { not: null }, date: { gt: new Date(w.recentStartMs), lte: new Date(w.endMs) } } }),
      ]);
      return explainSalesActivity(kpi, orders, cancelledRecent, now);
    }
    case "sales-growth": {
      const cached = peekCachedRevenueAnalytics(companyId, now)?.growthRatePercent;
      return explainSalesGrowth(await loadOrders(deps, companyId), now, cached?.status === "ok" ? cached.value : null);
    }
    case "month-to-date": {
      const orders = await loadOrders(deps, companyId);
      return explainMonthToDate(orders, now, await checkSheet(params.loadSheet, orders, now));
    }
    case "active-distributors": {
      const [distributors, orders] = await Promise.all([
        deps.distributor.findMany({ where: { companyId }, select: { id: true, name: true, status: true, onboardedAt: true, createdAt: true } }),
        loadOrders(deps, companyId),
      ]);
      return explainActiveDistributors(distributors, orders, now);
    }
    case "products": {
      const [products, orders] = await Promise.all([
        deps.product.findMany({ where: { companyId }, select: { id: true, name: true, sku: true, isActive: true, createdAt: true } }),
        loadOrders(deps, companyId),
      ]);
      return explainProducts(products, orders, now);
    }
    case "overdue-bills": {
      if (!params.loadOverdue) return explainOverdueNotConfigured(now);
      const loaded = await params.loadOverdue();
      if (loaded.status === "upstream_error") throw new KpiUpstreamError("Failed to fetch data from the FMS API", loaded.message);
      if (loaded.status === "layout_invalid") throw new KpiUpstreamError("The FMS payment sheet's layout was not recognised", { problems: loaded.problems });
      // Blank rows / formula errors: unavailable, never an overdue total of zero.
      if (loaded.status === "sheet_unusable") throw new KpiUpstreamError("The FMS payment sheet returned no usable rows", { detail: loaded.message, quality: loaded.quality });
      return explainOverdueBills(loaded, now);
    }
  }
}

export async function getKpiExplanation(deps: KpiExplanationPrismaDeps, aiProvider: AIProvider, params: GetKpiExplanationParams): Promise<KpiExplanationDTO> {
  const now = params.now ?? new Date();
  const key = `${params.companyId}:${params.kpi}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAtMs > now.getTime()) return cached.dto;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const work = (async () => {
    const { dto, aiEligible } = await build(deps, params, now);
    const result = aiEligible ? { ...dto, explanation: await narrateKpi(aiProvider, dto) } : dto;
    cache.set(key, { dto: result, expiresAtMs: now.getTime() + KPI_EXPLANATION_CACHE_TTL_MS });
    return result;
  })();
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
  }
}
