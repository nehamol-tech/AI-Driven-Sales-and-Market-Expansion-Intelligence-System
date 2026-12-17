import type { FmsRawRow } from "@ai-sales/shared";
import { cancelledFmsRowExternalRef, fmsAdjustmentRow, fmsRowExternalRef, normalizeFmsOrderRow } from "../fms/fms-order-sync.util.js";

/**
 * Checks one date range of the FMS "FMS Response" sheet against the sales
 * records the dashboard counts — read-only on both sides. Each sheet row is
 * judged with the sync's own rules (normalizeFmsOrderRow, the cancellation
 * and adjustment detectors), so every difference is attributed to a concrete
 * bill and reason, never estimated.
 *
 * A row belongs to the range by its Dispatched Date (the app's sale date),
 * or by its entry timestamp when it has no Dispatched Date.
 */

export interface ReconcileRecord {
  externalRef: string | null;
  billNo: string | null;
  orderValue: number;
}

export interface SheetReconciliation {
  from: string;
  to: string;
  sheetFetchedAt: string;
  /** Sum of every positive, numeric Bill Amount in the range — what adding up the sheet column gives. */
  sheetAmountTotal: number;
  sheetRows: number;
  databaseTotal: number;
  databaseOrders: number;
  /** Rows the sync rejects (missing or invalid fields) — not in the dashboard. */
  rejected: { billNo: string; amount: number | null; reason: string }[];
  /** Valid rows with no database record yet — normally picked up by the next sync. */
  notYetSynced: { billNo: string; amount: number }[];
  /** Database amount differs from the sheet row (e.g. a negative adjustment was folded in). */
  amountDifferences: { billNo: string; sheet: number; database: number }[];
  /** Database records in the range whose sheet row no longer exists. */
  notInSheet: { billNo: string; amount: number }[];
  /** Cancelled bills (Customer Name "CANCELLED") — correctly excluded. */
  cancelled: string[];
  /** Negative adjustment rows dated in the range. */
  adjustments: { billNo: string; amount: number }[];
  /** Bill numbers on more than one non-cancelled sheet row in the range. */
  duplicateBillNos: string[];
}

function text(v: unknown): string {
  return v === null || v === undefined ? "" : String(v).trim();
}

function rowDate(row: FmsRawRow): string {
  return (text(row["Dispatched Date"]) || text(row["टाइमस्टैम्प"])).slice(0, 10);
}

function amountOf(row: FmsRawRow): number | null {
  const t = text(row["Bill Amount"]).replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function reconcileSheetRange(
  rows: FmsRawRow[],
  records: ReconcileRecord[],
  range: { from: string; to: string },
  sheetFetchedAt: string,
): SheetReconciliation {
  const inRange = rows.filter((r) => {
    const d = rowDate(r);
    return d >= range.from && d <= range.to;
  });
  const byRef = new Map(records.filter((r) => r.externalRef).map((r) => [r.externalRef!, r]));
  const allSheetRefs = new Set(rows.map(fmsRowExternalRef).filter((r): r is string => r !== null));

  const result: SheetReconciliation = {
    from: range.from,
    to: range.to,
    sheetFetchedAt,
    sheetAmountTotal: 0,
    sheetRows: inRange.length,
    databaseTotal: records.reduce((s, r) => s + r.orderValue, 0),
    databaseOrders: records.length,
    rejected: [],
    notYetSynced: [],
    amountDifferences: [],
    notInSheet: [],
    cancelled: [],
    adjustments: [],
    duplicateBillNos: [],
  };

  const billCounts = new Map<string, number>();
  for (const row of inRange) {
    const billNo = text(row["Bill No."]);
    const amount = amountOf(row);
    if (amount !== null && amount > 0) result.sheetAmountTotal += amount;

    if (cancelledFmsRowExternalRef(row) !== null) {
      result.cancelled.push(billNo);
      continue;
    }
    const adjustment = fmsAdjustmentRow(row);
    if (adjustment) {
      result.adjustments.push({ billNo, amount: adjustment.amount });
      continue;
    }
    billCounts.set(billNo, (billCounts.get(billNo) ?? 0) + 1);

    const normalized = normalizeFmsOrderRow(row, { allowMissingCustomerName: true });
    if (!normalized.success) {
      result.rejected.push({ billNo, amount, reason: normalized.message });
      continue;
    }
    const record = byRef.get(normalized.data.externalRef);
    const sheetValue = Number(normalized.data.orderValue);
    if (!record) result.notYetSynced.push({ billNo, amount: sheetValue });
    else if (Math.round(record.orderValue * 100) !== Math.round(sheetValue * 100)) {
      result.amountDifferences.push({ billNo, sheet: sheetValue, database: record.orderValue });
    }
  }
  result.duplicateBillNos = [...billCounts.entries()].filter(([b, n]) => b && n > 1).map(([b]) => b);
  result.notInSheet = records
    .filter((r) => r.externalRef && !allSheetRefs.has(r.externalRef))
    .map((r) => ({ billNo: r.billNo ?? r.externalRef!, amount: r.orderValue }));
  return result;
}
