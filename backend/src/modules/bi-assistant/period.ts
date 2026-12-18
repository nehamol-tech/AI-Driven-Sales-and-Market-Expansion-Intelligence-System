/**
 * Turns the date part of a question into an exact India-calendar date range.
 * Pure (takes "today" as an argument) so every rule is unit-tested. Ranges are
 * inclusive India dates ("YYYY-MM-DD"); the India financial year runs
 * 1 April – 31 March. When no period is recognised the caller must say which
 * range it used — nothing here guesses silently.
 */
import { addDaysToKey, addMonthsToKey, daysInMonth } from "../../lib/india-date.js";

export interface Period {
  from: string;
  to: string;
  /** Human label shown with every figure, e.g. "FY 2026-27 (1 Apr 2026 – 31 Mar 2027)". */
  label: string;
}

export interface ParsedPeriods {
  /** Periods in the order they appear in the question (two for a comparison). */
  periods: Period[];
  /** True when the question itself named the period(s). */
  explicit: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

export function formatIndiaDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${d} ${MONTH_NAMES[m - 1]} ${y}`;
}

export function rangeLabel(from: string, to: string): string {
  return from === to ? formatIndiaDate(from) : `${formatIndiaDate(from)} – ${formatIndiaDate(to)}`;
}

function period(name: string, from: string, to: string, today: string): Period {
  // A period that has not started yet keeps its real dates (it simply has no bills) and says so.
  if (from > today) return { from, to, label: `${name} (not started yet) (${rangeLabel(from, to)})` };
  // Never report a range that runs into the future as if it were complete.
  const end = to > today ? today : to;
  const suffix = to > today ? " (to date)" : "";
  return { from, to: end, label: `${name}${suffix} (${rangeLabel(from, end)})` };
}

function monthPeriod(year: number, month: number, today: string, name?: string): Period {
  const key = `${year}-${String(month).padStart(2, "0")}`;
  return period(name ?? `${MONTH_NAMES[month - 1]} ${year}`, `${key}-01`, `${key}-${String(daysInMonth(key)).padStart(2, "0")}`, today);
}

/** Financial year that contains `dateKey`, as its starting calendar year (FY 2026-27 → 2026). */
export function fyStartYear(dateKey: string): number {
  const [y, m] = dateKey.split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

function fyPeriod(startYear: number, today: string, name?: string): Period {
  const label = name ?? `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
  return period(label, `${startYear}-04-01`, `${startYear + 1}-03-31`, today);
}

/** FY quarter: Q1 Apr–Jun, Q2 Jul–Sep, Q3 Oct–Dec, Q4 Jan–Mar. */
function fyQuarter(fyStart: number, q: number, today: string): Period {
  const startMonth = [4, 7, 10, 1][q - 1];
  const year = q === 4 ? fyStart + 1 : fyStart;
  const from = `${year}-${String(startMonth).padStart(2, "0")}-01`;
  const endKey = addMonthsToKey(from.slice(0, 7), 2);
  return period(`Q${q} FY ${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`, from, `${endKey}-${String(daysInMonth(endKey)).padStart(2, "0")}`, today);
}

function weekStart(dateKey: string): string {
  // Monday-based week.
  const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return addDaysToKey(dateKey, -((dow + 6) % 7));
}

/** Year for a bare month name: the most recent occurrence that is not in the future. */
function yearForMonth(month: number, today: string): number {
  const [ty, tm] = today.split("-").map(Number);
  return month <= tm ? ty : ty - 1;
}

function parseExplicitDate(text: string): string | null {
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // Indian order: day/month/year
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  const named = text.match(new RegExp(`^(\\d{1,2})\\s*${MONTH_RE}\\s*,?\\s*(\\d{4})$`, "i"));
  if (named) return `${named[3]}-${String(MONTHS[named[2].toLowerCase()]).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
  return null;
}

function isValidKey(key: string): boolean {
  const d = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === key;
}

interface Match {
  index: number;
  length: number;
  period: Period;
}

/** Finds every period named in the question. */
export function parsePeriods(question: string, today: string): ParsedPeriods {
  const q = question.toLowerCase().replace(/[’']/g, "'");
  const found: Match[] = [];
  const take = (re: RegExp, build: (m: RegExpExecArray) => Period | null) => {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = g.exec(q))) {
      const start = m.index;
      const end = start + m[0].length;
      if (found.some((f) => start < f.index + f.length && end > f.index)) continue; // already covered by a longer match
      const p = build(m);
      if (p) found.push({ index: start, length: m[0].length, period: p });
    }
  };
  const [ty, tm] = today.split("-").map(Number);
  const thisMonthKey = today.slice(0, 7);
  const fy = fyStartYear(today);

  // Longest / most specific forms first.
  take(/\b(?:between|from)\s+([0-9a-z ,/.-]+?)\s+(?:and|to|till|until)\s+([0-9a-z ,/.-]+?)(?=$|[?.!]|\s+(?:for|by|of|in)\b)/, (m) => {
    const a = parseExplicitDate(m[1].trim());
    const b = parseExplicitDate(m[2].trim());
    if (!a || !b || !isValidKey(a) || !isValidKey(b)) return null;
    const [from, to] = a <= b ? [a, b] : [b, a];
    return period("Custom range", from, to, today);
  });
  take(/\bq([1-4])\s*(?:of\s*)?(?:fy\s*(\d{4})\s*[-/–]\s*\d{2,4}|this fy|this financial year)?/, (m) => fyQuarter(m[2] ? Number(m[2]) : fy, Number(m[1]), today));
  take(/\b(?:fy|financial year|f\.y\.)\s*(\d{4})\s*[-/–]\s*(\d{2,4})\b/, (m) => fyPeriod(Number(m[1]), today));
  take(/\b(this|current|last|previous)\s+(?:fy|financial year)\b/, (m) => (m[1] === "last" || m[1] === "previous" ? fyPeriod(fy - 1, today) : fyPeriod(fy, today)));
  take(/\b(?:ytd|year to date|fytd)\b/, () => fyPeriod(fy, today, `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")} to date`));
  take(new RegExp(`\\b${MONTH_RE}\\s*,?\\s*(\\d{4})\\b`), (m) => monthPeriod(Number(m[2]), MONTHS[m[1]], today));
  take(/\b(?:last|past|previous)\s+(\d{1,3})\s+(day|days|week|weeks|month|months)\b/, (m) => {
    const n = Number(m[1]);
    if (n <= 0) return null;
    if (m[2].startsWith("day")) return period(`Last ${n} days`, addDaysToKey(today, -(n - 1)), today, today);
    if (m[2].startsWith("week")) return period(`Last ${n} weeks`, addDaysToKey(today, -(n * 7 - 1)), today, today);
    // Last N complete months.
    const startKey = addMonthsToKey(thisMonthKey, -n);
    const endKey = addMonthsToKey(thisMonthKey, -1);
    return period(`Last ${n} complete months`, `${startKey}-01`, `${endKey}-${String(daysInMonth(endKey)).padStart(2, "0")}`, today);
  });
  take(/\b(this|current|last|previous)\s+month\b|\bmtd\b|\bmonth to date\b/, (m) => {
    if (m[1] === "last" || m[1] === "previous") {
      const [y, mo] = addMonthsToKey(thisMonthKey, -1).split("-").map(Number);
      return monthPeriod(y, mo, today, "Last month");
    }
    return monthPeriod(ty, tm, today, "This month");
  });
  take(/\b(this|current|last|previous)\s+week\b/, (m) => {
    const start = weekStart(today);
    if (m[1] === "last" || m[1] === "previous") return period("Last week", addDaysToKey(start, -7), addDaysToKey(start, -1), today);
    return period("This week", start, addDaysToKey(start, 6), today);
  });
  take(/\b(this|current|last|previous)\s+(?:calendar\s+)?year\b/, (m) => {
    const y = m[1] === "last" || m[1] === "previous" ? ty - 1 : ty;
    return period(`Calendar year ${y}`, `${y}-01-01`, `${y}-12-31`, today);
  });
  take(/\btoday\b/, () => period("Today", today, today, today));
  take(/\byesterday\b/, () => {
    const y = addDaysToKey(today, -1);
    return period("Yesterday", y, y, today);
  });
  take(new RegExp(`\\b(?:in|for|during|of|vs\\.?|versus|and|with)\\s+${MONTH_RE}\\b`), (m) => {
    const month = MONTHS[m[1]];
    return monthPeriod(yearForMonth(month, today), month, today);
  });
  take(/\b(?:in|for|during)\s+(20\d{2})\b/, (m) => period(`Calendar year ${m[1]}`, `${m[1]}-01-01`, `${m[1]}-12-31`, today));

  found.sort((a, b) => a.index - b.index);
  return { periods: found.map((f) => f.period), explicit: found.length > 0 };
}

/** The default when a question names no period: the current financial year to date. */
export function defaultPeriod(today: string): Period {
  return fyPeriod(fyStartYear(today), today);
}

/** The period of the same length immediately before `p` (for "compared with the previous period"). */
export function previousPeriodOf(p: Period): Period {
  const days = Math.round((Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`)) / 86_400_000) + 1;
  const to = addDaysToKey(p.from, -1);
  const from = addDaysToKey(to, -(days - 1));
  return { from, to, label: `Previous ${days} days (${rangeLabel(from, to)})` };
}
