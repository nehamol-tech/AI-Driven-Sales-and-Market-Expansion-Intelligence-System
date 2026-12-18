/**
 * Date coverage of the stored sales records: which dates the database actually
 * holds, compared with the period(s) a question asks about. This answers
 * "is there any data for that period?" — so ₹0 for a period before the first
 * stored sale is reported as "no data", not "zero sales".
 *
 * Deliberately separate from:
 * - source freshness (BiSourceDTO / sync-state.ts): when the data was last synced;
 * - text-parsing coverage (BiParseCoverageDTO): how much of a free-text field could be read.
 *
 * The range is read from the database on every answer; nothing is assumed.
 */
import type { BiDataCoverageDTO } from "@ai-sales/shared";
import { indiaDateKey } from "../../lib/india-date.js";
import { formatIndiaDate } from "./period.js";
import type { Period } from "./period.js";
import type { ReadOnlyTx } from "./read-only.js";

export interface StoredRange {
  /** India-time YYYY-MM-DD of the earliest / latest counted sale; null when none exist. */
  firstDate: string | null;
  lastDate: string | null;
}

type CoverageStatus = BiDataCoverageDTO["periods"][number]["status"];

/** Pure: how one period relates to the stored range. Dates are YYYY-MM-DD strings (compare lexically). */
export function classifyPeriod(period: Pick<Period, "from" | "to">, range: StoredRange): CoverageStatus {
  if (!range.firstDate || !range.lastDate) return "no_records";
  if (period.to < range.firstDate) return "before_records";
  if (period.from > range.lastDate) return "after_latest_record";
  if (period.from < range.firstDate) return "starts_before_records";
  return "within";
}

/** Pure: the coverage block for an answer's periods. */
export function buildDataCoverage(periods: readonly Period[], range: StoredRange): BiDataCoverageDTO {
  return {
    source: "sales_database",
    firstDate: range.firstDate,
    lastDate: range.lastDate,
    periods: periods.map((p) => ({ label: p.label, from: p.from, to: p.to, status: classifyPeriod(p, range) })),
  };
}

/** Pure: plain statements for every period that is not fully covered. Empty when all are. */
export function coverageLimitations(coverage: BiDataCoverageDTO): string[] {
  const first = coverage.firstDate ? formatIndiaDate(coverage.firstDate) : null;
  const last = coverage.lastDate ? formatIndiaDate(coverage.lastDate) : null;
  const out: string[] = [];
  for (const p of coverage.periods) {
    switch (p.status) {
      case "no_records":
        out.push(`There are no counted sales records in the database, so figures for ${p.label} show no data — not zero sales.`);
        break;
      case "before_records":
        out.push(`Sales records in the database start on ${first}. ${p.label} is entirely before that, so its figures mean "no data", not zero sales.`);
        break;
      case "starts_before_records":
        out.push(`Sales records in the database start on ${first}. ${p.label} begins earlier, so only ${first} onwards is included.`);
        break;
      case "after_latest_record":
        out.push(`The latest stored sale is dated ${last}. Nothing is stored for ${p.label}; see the source's sync time for how current the data is.`);
        break;
      case "within":
        break;
    }
  }
  return out;
}

/** Earliest and latest counted sale date for the company, in India time. Read-only. */
export async function storedSalesRange(tx: ReadOnlyTx, companyId: string): Promise<StoredRange> {
  const rows = await tx.$queryRaw<Array<{ first: Date | null; last: Date | null }>>`
    SELECT MIN(s."date") AS first, MAX(s."date") AS last FROM "SalesRecord" s
    WHERE s."companyId" = ${companyId} AND s."cancelledAt" IS NULL`;
  const r = rows[0];
  return { firstDate: r?.first ? indiaDateKey(r.first) : null, lastDate: r?.last ? indiaDateKey(r.last) : null };
}
