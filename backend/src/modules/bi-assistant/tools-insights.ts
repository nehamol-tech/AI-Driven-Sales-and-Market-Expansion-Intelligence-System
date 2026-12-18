/**
 * Phase 2 business-assistant tools: customer counts, customers growing or
 * declining, salesperson activity and a customer's ordering frequency.
 *
 * Same rules as tools.ts: read-only queries inside the caller's READ ONLY
 * transaction, money added up in exact integer paise, only non-cancelled
 * bills counted, every answer states its calculation, date range, source and
 * the bills behind it. Nothing is estimated: when the stored history cannot
 * support a figure (e.g. "new" customers in the first period of the data),
 * the figure is shown as unknown with the reason.
 */
import { Prisma } from "@prisma/client";
import { addDaysToKey, indiaDayStart, indiaDateKey } from "../../lib/india-date.js";
import { storedSalesRange } from "./data-coverage.js";
import { formatIndiaDate, rangeLabel, type Period } from "./period.js";
import {
  emptyAnswer,
  evidenceIds,
  exclusionLines,
  filterText,
  formatINR,
  ORDER_TAKEN,
  PAISE_SUM,
  pct,
  rupees,
  salesSource,
  salesTotals,
  salesWhere,
  utcTimestamp,
  type SalesFilters,
  type ToolContext,
  type ToolResult,
} from "./tools.js";

const daysBetween = (fromKey: string, toKey: string) => Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------
// Customer counts: active, new and returning
// ---------------------------------------------------------------------------

export async function customerCounts(ctx: ToolContext, p: Period, f: SalesFilters): Promise<ToolResult> {
  const where = salesWhere(ctx.companyId, p, f);
  // First-ever bill per customer is taken over ALL stored history and every salesperson: "new" means new to the business.
  const firstEver = salesWhere(ctx.companyId, null, {});
  const [rows, t, range, ids, source, excluded] = await Promise.all([
    ctx.tx.$queryRaw<{ accountId: string; name: string; total: string; bills: number; first: Date }[]>`
      WITH first_bill AS (SELECT s."accountId", MIN(s."date") AS first FROM "SalesRecord" s WHERE ${firstEver} AND s."accountId" IS NOT NULL GROUP BY 1)
      SELECT s."accountId", a."name", ${PAISE_SUM} AS total, COUNT(*)::int AS bills, fb.first
      FROM "SalesRecord" s JOIN "Account" a ON a."id" = s."accountId" JOIN first_bill fb ON fb."accountId" = s."accountId"
      WHERE ${where} GROUP BY s."accountId", a."name", fb.first ORDER BY SUM(s."orderValue") DESC, a."name" ASC`,
    salesTotals(ctx.tx, ctx.companyId, p, f),
    storedSalesRange(ctx.tx, ctx.companyId),
    evidenceIds(ctx.tx, Prisma.sql`${where} AND s."accountId" IS NOT NULL`),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    exclusionLines(ctx.tx, ctx.companyId, p, f),
  ]);
  // "New" needs stored history before the period: otherwise every customer would look new.
  const canSplit = range.firstDate !== null && p.from > range.firstDate;
  const isNew = (r: (typeof rows)[number]) => indiaDateKey(r.first) >= p.from;
  const fresh = canSplit ? rows.filter(isNew) : [];
  const returning = canSplit ? rows.filter((r) => !isNew(r)) : [];
  const paise = (xs: typeof rows) => xs.reduce((s, r) => s + Number(r.total), 0);
  const who = f.salesperson ? ` — ${f.salesperson}` : "";

  const a = emptyAnswer("customer_counts", `Customers: active, new and returning${who}`);
  a.dateRanges = [p];
  a.figures = [
    { label: "Active customers (at least one bill)", value: rows.length, unit: "count" },
    { label: "New customers (first stored bill in this period)", value: canSplit ? fresh.length : null, unit: "count" },
    { label: "Returning customers (billed before this period too)", value: canSplit ? returning.length : null, unit: "count" },
    { label: "Sales from new customers", value: canSplit ? rupees(paise(fresh)) : null, unit: "INR" },
    { label: "Sales from returning customers", value: canSplit ? rupees(paise(returning)) : null, unit: "INR" },
    { label: "Total sales value", value: t.total, unit: "INR" },
  ];
  a.summary =
    rows.length === 0
      ? [`No bills linked to a customer${who} were found for ${p.label}.`]
      : canSplit
        ? [`${rows.length} customer(s) bought${who} in ${p.label}: ${fresh.length} new and ${returning.length} returning.`]
        : [
            `${rows.length} customer(s) bought${who} in ${p.label}.`,
            `New vs returning can't be told apart for this period: the stored sales records start on ${range.firstDate ? formatIndiaDate(range.firstDate) : "an unknown date"}, so there is no earlier history to compare with.`,
          ];
  a.calculation = [
    ...filterText(p, f),
    "Active customers = distinct customer accounts with at least one counted bill in the period.",
    "A customer's first bill = its earliest counted bill in ALL stored records (any salesperson).",
    "New = first bill falls inside the period; Returning = first bill is before the period. Sales split = SUM(Bill Amount) of each group in the period.",
    range.firstDate
      ? `Stored records start on ${formatIndiaDate(range.firstDate)}: "new" means "no stored bill before this period", not "never bought before ${formatIndiaDate(range.firstDate)}".`
      : "There are no counted sales records.",
    ...excluded,
  ];
  a.sources = [source];
  const listed = canSplit ? fresh : rows;
  a.table = {
    columns: [
      { key: "customer", label: canSplit ? "New customer" : "Customer", unit: "text" },
      { key: "firstBill", label: "First stored bill", unit: "date" },
      { key: "sales", label: "Sales in period", unit: "INR" },
      { key: "bills", label: "Bills in period", unit: "count" },
    ],
    rows: listed.slice(0, 100).map((r) => ({ customer: r.name, firstBill: indiaDateKey(r.first), sales: rupees(r.total), bills: r.bills })),
    rowAccountIds: listed.slice(0, 100).map((r) => r.accountId),
  };
  if (listed.length > 100) a.notes.push(`The table shows the first 100 of ${listed.length} customers (highest sales first).`);
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill of the active customers in the period" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

// ---------------------------------------------------------------------------
// Customers growing or declining between two periods
// ---------------------------------------------------------------------------

export type MoverDirection = "up" | "down" | "both";

export function moverDirection(question: string): MoverDirection {
  const q = question.toLowerCase();
  const down = /\b(declin\w*|drop\w*|fell|fall\w*|decreas\w*|reduc\w*|worse\w*|losers?|down|less)\b/.test(q);
  const up = /\b(grow\w*|grew|increas\w*|improv\w*|gainers?|up|more|rising|rose)\b/.test(q);
  return down && !up ? "down" : up && !down ? "up" : "both";
}

export async function customerMovers(ctx: ToolContext, current: Period, previous: Period, n: number, f: SalesFilters, direction: MoverDirection): Promise<ToolResult> {
  const [rows, ta, tb, source, exA, exB] = await Promise.all([
    ctx.tx.$queryRaw<{ accountId: string; name: string; a: string; b: string }[]>`
      SELECT s."accountId", acc."name",
        COALESCE(SUM(ROUND(s."orderValue" * 100)) FILTER (WHERE ${salesWhere(ctx.companyId, current, f)}), 0)::bigint::text AS a,
        COALESCE(SUM(ROUND(s."orderValue" * 100)) FILTER (WHERE ${salesWhere(ctx.companyId, previous, f)}), 0)::bigint::text AS b
      FROM "SalesRecord" s JOIN "Account" acc ON acc."id" = s."accountId"
      WHERE (${salesWhere(ctx.companyId, current, f)}) OR (${salesWhere(ctx.companyId, previous, f)})
      GROUP BY s."accountId", acc."name"`,
    salesTotals(ctx.tx, ctx.companyId, current, f),
    salesTotals(ctx.tx, ctx.companyId, previous, f),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    exclusionLines(ctx.tx, ctx.companyId, current, f),
    exclusionLines(ctx.tx, ctx.companyId, previous, f),
  ]);
  const withChange = rows.map((r) => ({ ...r, aP: Number(r.a), bP: Number(r.b), dP: Number(r.a) - Number(r.b) }));
  const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name);
  const up = withChange.filter((r) => r.dP > 0).sort((x, y) => y.dP - x.dP || byName(x, y));
  const down = withChange.filter((r) => r.dP < 0).sort((x, y) => x.dP - y.dP || byName(x, y));
  const flat = withChange.filter((r) => r.dP === 0).length;
  const listed = direction === "up" ? up.slice(0, n) : direction === "down" ? down.slice(0, n) : [...up.slice(0, n), ...down.slice(0, n)];
  const ids = listed.length
    ? await evidenceIds(
        ctx.tx,
        Prisma.sql`((${salesWhere(ctx.companyId, current, f)}) OR (${salesWhere(ctx.companyId, previous, f)})) AND s."accountId" IN (${Prisma.join(listed.map((r) => r.accountId))})`,
      )
    : [];
  const who = f.salesperson ? ` — ${f.salesperson}` : "";
  const title = direction === "up" ? "Customers growing" : direction === "down" ? "Customers declining" : "Customers growing and declining";

  const a = emptyAnswer("customer_movers", `${title}${who}`);
  a.dateRanges = [current, previous];
  a.figures = [
    { label: "Customers with higher sales", value: up.length, unit: "count" },
    { label: "Customers with lower sales", value: down.length, unit: "count" },
    { label: "Customers unchanged", value: flat, unit: "count" },
    { label: "Customers who bought only in the earlier period", value: withChange.filter((r) => r.aP === 0).length, unit: "count" },
    { label: "Customers who bought only in the later period", value: withChange.filter((r) => r.bP === 0).length, unit: "count" },
    { label: `Total sales: ${current.label}`, value: ta.total, unit: "INR" },
    { label: `Total sales: ${previous.label}`, value: tb.total, unit: "INR" },
  ];
  const biggest = direction === "up" ? up[0] : direction === "down" ? down[0] : (down[0] && (!up[0] || -down[0].dP > up[0].dP) ? down[0] : up[0]);
  a.summary =
    withChange.length === 0
      ? [`No bills linked to a customer${who} were found in either period.`]
      : [
          `Between ${previous.label} and ${current.label}: ${up.length} customer(s) bought more, ${down.length} bought less and ${flat} unchanged.`,
          ...(biggest ? [`Largest change: ${biggest.name}, ${biggest.dP > 0 ? "up" : "down"} ${formatINR(rupees(Math.abs(biggest.dP)))}.`] : []),
        ];
  a.calculation = [
    ...filterText(null, f),
    `Period A (later): ${current.label}. Period B (earlier): ${previous.label}. Each customer's sales = SUM(Bill Amount) of its counted bills in that period.`,
    "Change = A − B per customer account. Growing = change above ₹0, declining = below ₹0. Sorted by the size of the change; ties by name.",
    `Change % = (A − B) ÷ B × 100; not calculable when B is ₹0 (a customer who bought only in period A).`,
    "Only bills linked to a customer account are compared.",
    ...exA.slice(0, -1).map((l) => `Period A — ${l}`),
    ...exB.slice(0, -1).map((l) => `Period B — ${l}`),
    exA[exA.length - 1],
  ];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "customer", label: "Customer", unit: "text" },
      { key: "later", label: current.label, unit: "INR" },
      { key: "earlier", label: previous.label, unit: "INR" },
      { key: "change", label: "Change", unit: "INR" },
      { key: "changePct", label: "Change %", unit: "percent" },
    ],
    rows: listed.map((r) => ({ customer: r.name, later: rupees(r.aP), earlier: rupees(r.bP), change: rupees(r.dP), changePct: pct(r.dP, r.bP) })),
    rowAccountIds: listed.map((r) => r.accountId),
  };
  if (listed.length > 0) {
    a.chart = { type: "bar", xKey: "customer", series: [{ key: "change", label: "Change (₹)", unit: "INR" }], data: listed.slice(0, 20).map((r) => ({ customer: r.name, change: rupees(r.dP) })) };
  }
  a.notes.push(`Showing up to ${n} customer(s) ${direction === "both" ? "in each direction" : ""} — ask "top 20 customers declining …" for more.`.replace("  ", " "));
  a.evidence = { kind: "sales_records", total: ids.length, description: "Every bill of the listed customers in both periods" };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

// ---------------------------------------------------------------------------
// Salesperson activity: latest bill per "Order Taken" name
// ---------------------------------------------------------------------------

export async function salespersonActivity(ctx: ToolContext, days: number): Promise<ToolResult> {
  const windowFrom = addDaysToKey(ctx.today, -(days - 1));
  const windowStart = indiaDayStart(windowFrom);
  const all = salesWhere(ctx.companyId, null, {});
  const [rows, source] = await Promise.all([
    ctx.tx.$queryRaw<{ person: string | null; last: Date; bills: number; total: string; recent: number; lastId: string }[]>`
      SELECT ${ORDER_TAKEN} AS person, MAX(s."date") AS last, COUNT(*)::int AS bills, ${PAISE_SUM} AS total,
             (COUNT(*) FILTER (WHERE s."date" >= ${utcTimestamp(windowStart)}))::int AS recent,
             (ARRAY_AGG(s."id" ORDER BY s."date" DESC, s."externalRef" DESC NULLS LAST))[1] AS "lastId"
      FROM "SalesRecord" s WHERE ${all} GROUP BY 1 ORDER BY MAX(s."date") ASC, 1 ASC`,
    salesSource(ctx.tx, ctx.companyId, ctx.now),
  ]);
  const named = rows.filter((r) => r.person !== null);
  const inactive = named.filter((r) => r.recent === 0);
  const a = emptyAnswer("salesperson_activity", `Salesperson activity — last ${days} days`);
  const windowPeriod = { from: windowFrom, to: ctx.today, label: `Last ${days} days (${rangeLabel(windowFrom, ctx.today)})` };
  a.dateRanges = [windowPeriod];
  a.figures = [
    { label: "Salespeople with any stored bill", value: named.length, unit: "count" },
    { label: `With no bill in the last ${days} days`, value: inactive.length, unit: "count" },
    { label: `With at least one bill in the last ${days} days`, value: named.length - inactive.length, unit: "count" },
  ];
  a.summary =
    named.length === 0
      ? ["No stored bill has an \"Order Taken\" name."]
      : inactive.length === 0
        ? [`Every salesperson with stored bills has at least one bill in the last ${days} days.`]
        : [`${inactive.length} of ${named.length} salespeople have no bill in the last ${days} days: ${inactive.map((r) => `${r.person} (latest ${formatIndiaDate(indiaDateKey(r.last))})`).join(", ")}.`];
  a.calculation = [
    "Rows: every counted (non-cancelled) bill in the database, all stored history.",
    "Grouped by the FMS Response sheet's \"Order Taken\" column, exactly as typed (after trimming spaces); a blank Order Taken is its own row and is not counted as a salesperson.",
    `Latest bill = the most recent sale date per name. "No bill in the last ${days} days" = no bill dated ${formatIndiaDate(windowFrom)} to ${formatIndiaDate(ctx.today)}.`,
    "Sorted with the longest-inactive first.",
  ];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "person", label: "Order taken by", unit: "text" },
      { key: "lastBill", label: "Latest bill", unit: "date" },
      { key: "daysSince", label: "Days since", unit: "days" },
      { key: "recent", label: `Bills, last ${days} days`, unit: "count" },
      { key: "bills", label: "Bills, all history", unit: "count" },
      { key: "sales", label: "Sales, all history", unit: "INR" },
    ],
    rows: rows.map((r) => {
      const last = indiaDateKey(r.last);
      return { person: r.person ?? "(blank in sheet)", lastBill: last, daysSince: daysBetween(last, ctx.today), recent: r.recent, bills: r.bills, sales: rupees(r.total) };
    }),
  };
  a.notes.push("Names are exactly as typed in the sheet's \"Order Taken\" column; two spellings of one person appear as two rows. They are not linked to app user accounts.");
  a.evidence = { kind: "sales_records", total: rows.length, description: "Each name's latest bill" };
  return { answer: a, evidence: { kind: "sales_records", ids: rows.map((r) => r.lastId) } };
}

// ---------------------------------------------------------------------------
// One customer's ordering frequency
// ---------------------------------------------------------------------------

export async function customerOrderFrequency(ctx: ToolContext, account: { id: string; name: string }): Promise<ToolResult> {
  const f: SalesFilters = { accountId: account.id, accountName: account.name };
  const where = salesWhere(ctx.companyId, null, f);
  const [days, t, ids, source, excluded] = await Promise.all([
    ctx.tx.$queryRaw<{ day: string; bills: number; total: string }[]>`
      SELECT to_char(((s."date" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS day, COUNT(*)::int AS bills, ${PAISE_SUM} AS total
      FROM "SalesRecord" s WHERE ${where} GROUP BY 1 ORDER BY 1`,
    salesTotals(ctx.tx, ctx.companyId, null, f),
    evidenceIds(ctx.tx, where),
    salesSource(ctx.tx, ctx.companyId, ctx.now),
    exclusionLines(ctx.tx, ctx.companyId, null, f),
  ]);
  const gaps = days.slice(1).map((d, i) => daysBetween(days[i].day, d.day));
  const sorted = [...gaps].sort((x, y) => x - y);
  const median = sorted.length === 0 ? null : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const average = gaps.length ? Math.round((gaps.reduce((s, g) => s + g, 0) / gaps.length) * 10) / 10 : null;
  const first = days[0]?.day ?? null;
  const last = days[days.length - 1]?.day ?? null;
  const since = last ? daysBetween(last, ctx.today) : null;

  const a = emptyAnswer("customer_order_frequency", `Ordering frequency — ${account.name}`);
  if (first && last) a.dateRanges = [{ from: first, to: ctx.today, label: `All stored history (${rangeLabel(first, ctx.today)})` }];
  a.figures = [
    { label: "Days with at least one bill", value: days.length, unit: "count" },
    { label: "Bills, all stored history", value: t.bills, unit: "count" },
    { label: "Average gap between order days", value: average, unit: "days" },
    { label: "Median gap between order days", value: median, unit: "days" },
    { label: "Longest gap", value: sorted.length ? sorted[sorted.length - 1] : null, unit: "days" },
    { label: "Latest bill", value: last, unit: "date" },
    { label: "Days since latest bill", value: since, unit: "days" },
  ];
  a.summary =
    days.length === 0
      ? [`${account.name} has no counted bills in the stored records.`]
      : days.length < 2
        ? [`${account.name} has bills on only one day (${formatIndiaDate(first!)}), so an ordering frequency can't be measured.`]
        : [
            `${account.name} ordered on ${days.length} different days between ${formatIndiaDate(first!)} and ${formatIndiaDate(last!)}: typically every ${median} day(s) (median), ${average} on average.`,
            `Latest bill: ${formatIndiaDate(last!)}, ${since} day(s) ago${median !== null && since! > median * 2 ? " — more than twice the usual gap." : "."}`,
          ];
  a.calculation = [
    ...filterText(null, f),
    "Order days = distinct India calendar days with at least one counted bill (several bills on one day count as one order day).",
    "Gap = days between consecutive order days. Average and median are taken over every gap in the stored history; the longest gap is the maximum.",
    "Days since latest bill = today (India) − the latest order day.",
    "Stored history only: orders before the first stored record are not known.",
    ...excluded,
  ];
  a.sources = [source];
  a.table = {
    columns: [
      { key: "day", label: "Order day", unit: "date" },
      { key: "gap", label: "Days since previous", unit: "days" },
      { key: "bills", label: "Bills", unit: "count" },
      { key: "sales", label: "Sales", unit: "INR" },
    ],
    rows: days
      .map((d, i) => ({ day: d.day, gap: i === 0 ? null : gaps[i - 1], bills: d.bills, sales: rupees(d.total) }))
      .reverse()
      .slice(0, 50),
  };
  if (days.length > 50) a.notes.push(`The table shows the latest 50 of ${days.length} order days.`);
  a.evidence = { kind: "sales_records", total: ids.length, description: `Every bill of ${account.name}` };
  return { answer: a, evidence: { kind: "sales_records", ids } };
}

// ---------------------------------------------------------------------------
// Leads, follow-ups, advertising, distributors: the app's own (non-FMS) records
// ---------------------------------------------------------------------------

export type ModuleTopic = "leads" | "follow_ups" | "advertising" | "distributors" | "target_markets";

export function moduleTopic(question: string): ModuleTopic {
  const q = question.toLowerCase();
  if (/\b(campaigns?|ads|advert\w*|ad spend|marketing spend|impressions|clicks)\b/.test(q)) return "advertising";
  if (/\bdistributors?\b/.test(q)) return "distributors";
  if (/\btarget (states?|markets?)\b/.test(q)) return "target_markets";
  if (/\bfollow[- ]?ups?\b/.test(q) && !/\b(leads?|prospects?)\b/.test(q)) return "follow_ups";
  return "leads";
}

const TOPIC_TEXT: Record<ModuleTopic, { title: string; label: string }> = {
  leads: { title: "Leads and prospects", label: "lead (prospect)" },
  follow_ups: { title: "Follow-ups", label: "follow-up" },
  advertising: { title: "Advertising", label: "advertising campaign" },
  distributors: { title: "Distributors", label: "distributor" },
  target_markets: { title: "Target markets", label: "target state" },
};

export async function moduleRecords(ctx: ToolContext, topic: ModuleTopic): Promise<ToolResult> {
  const where = { companyId: ctx.companyId };
  const [prospects, scored, followUps, openFollowUps, campaigns, distributors, targetStates] = await Promise.all([
    ctx.tx.prospect.count({ where }),
    ctx.tx.leadScore.count({ where: { ...where, isLatest: true } }),
    ctx.tx.followUp.count({ where }),
    ctx.tx.followUp.count({ where: { ...where, status: "PENDING" } }),
    ctx.tx.adCampaign.count({ where }),
    ctx.tx.distributor.count({ where }),
    ctx.tx.companyTargetState.count({ where }),
  ]);
  const counts: Record<ModuleTopic, number> = { leads: prospects, follow_ups: followUps, advertising: campaigns, distributors, target_markets: targetStates };
  const n = counts[topic];
  const t = TOPIC_TEXT[topic];
  const a = emptyAnswer("app_module_records", t.title);
  a.figures = [
    { label: "Prospects (leads)", value: prospects, unit: "count" },
    { label: "Customers / prospects with a current lead score", value: scored, unit: "count" },
    { label: "Follow-ups (all)", value: followUps, unit: "count" },
    { label: "Follow-ups pending", value: openFollowUps, unit: "count" },
    { label: "Advertising campaigns", value: campaigns, unit: "count" },
    { label: "Distributors", value: distributors, unit: "count" },
    { label: "Target states", value: targetStates, unit: "count" },
  ];
  a.summary =
    n === 0
      ? [
          `There are no ${t.label} records in this app's database, so no ${t.title.toLowerCase()} figures can be given. This means the data has not been entered or imported here — it does not mean the business has none.`,
          "Sales bills from the FMS are not leads and are not counted as such.",
        ]
      : [`This app's database holds ${n} ${t.label} record(s).`, "These are records entered or imported in this app; they are not synced from the FMS sheets."];
  a.calculation = [
    "Each figure = number of records of that kind for your company in this app's database, counted at the time of this answer.",
    "Lead score count = records marked as the latest score (one per scored customer or prospect).",
    "Pending follow-ups = follow-ups whose status is PENDING.",
    "No date filter is applied: these are all records currently stored.",
  ];
  a.sources = [
    {
      name: "App records (database) — Prospects, Lead scores, Follow-ups, Advertising, Distributors, Target states",
      kind: "database",
      syncedAt: ctx.now.toISOString(),
      syncState: "live",
      syncMessage: "Counted from the app's database for this answer. These records are entered in the app, not synced from the FMS.",
      detail: "Payment follow-ups recorded in the Account_Process sheet are separate — ask about outstanding balances for those.",
    },
  ];
  a.notes.push("Detailed lead, campaign and distributor analysis isn't part of this assistant yet; only record counts are shown.");
  return { answer: a, evidence: null };
}
