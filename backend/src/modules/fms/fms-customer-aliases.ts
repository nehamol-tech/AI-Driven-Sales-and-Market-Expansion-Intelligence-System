import { readFileSync } from "node:fs";
import { normalizeAccountName } from "../leads/account-resolution.service.js";
import { isMissingCustomerLabel, type FmsOrderMetadata } from "./fms-order-sync.util.js";

/**
 * Customer-name spelling variants in "FMS Response" → the existing Account's
 * exact name, so a variant's orders link to that Account instead of creating
 * a duplicate (exact-name matching in account-resolution.service.ts can't see
 * them as the same customer).
 *
 * No customer names live in source code. The map is built from data:
 * 1. Learned — every synced SalesRecord keeps the sheet's original spelling in
 *    metadata.fms.customerName and the reviewed Account name it was filed
 *    under in customerName. A spelling that has always been filed under one
 *    different name is a reviewed variant of that name.
 * 2. Reviewed file (optional) — FMS_CUSTOMER_ALIASES_FILE, a JSON object
 *    {"sheet spelling": "Existing Account name"} kept outside the repository,
 *    for new variants that have no synced history yet. Its entries take
 *    precedence over learned ones, never over an exact Account match.
 *
 * Nothing here creates, renames or merges an Account: an alias whose target
 * Account doesn't exist fails the row (see fms-order-history-sync.service.ts).
 */

export type AliasDecision =
  | { kind: "none" } // use the sheet spelling as written
  | { kind: "alias"; target: string; origin: "learned" | "reviewed" }
  | { kind: "ambiguous"; targets: number }; // filed under several names: needs review, never guessed

export interface CustomerAliasIndex {
  resolve(sheetName: string): AliasDecision;
  readonly size: { learned: number; reviewed: number; ambiguous: number };
}

interface RecordLike {
  customerName: string;
  metadata: unknown;
}

/**
 * Builds the alias index.
 * - `records`: existing FMS_SYNC SalesRecords (customerName + metadata).
 * - `existingAccountNames`: normalizedName of every Account in the company —
 *   a sheet spelling that is itself an existing Account always resolves to
 *   that Account (an exact match wins over any alias).
 * - `reviewed`: entries from the reviewed alias file, if any.
 */
export function buildCustomerAliasIndex(
  records: readonly RecordLike[],
  existingAccountNames: ReadonlySet<string>,
  reviewed: ReadonlyMap<string, string> = new Map(),
): CustomerAliasIndex {
  const targetsBySpelling = new Map<string, Map<string, string>>(); // spelling → normalized target → exact target
  const filedAsItself = new Set<string>();

  for (const record of records) {
    const sheetName = (record.metadata as { fms?: Partial<FmsOrderMetadata> } | null)?.fms?.customerName;
    if (typeof sheetName !== "string" || !sheetName.trim()) continue;
    if (isMissingCustomerLabel(sheetName) || isMissingCustomerLabel(record.customerName) || !record.customerName.trim()) continue;
    const spelling = normalizeAccountName(sheetName);
    const target = normalizeAccountName(record.customerName);
    if (spelling === target) {
      filedAsItself.add(spelling);
      continue;
    }
    const targets = targetsBySpelling.get(spelling) ?? new Map<string, string>();
    if (!targets.has(target)) targets.set(target, record.customerName);
    targetsBySpelling.set(spelling, targets);
  }

  const learned = new Map<string, string>();
  const ambiguous = new Map<string, number>();
  for (const [spelling, targets] of targetsBySpelling) {
    // Filed under several names, or sometimes under its own spelling: not a settled variant.
    const count = targets.size + (filedAsItself.has(spelling) ? 1 : 0);
    if (count === 1) learned.set(spelling, [...targets.values()][0]);
    else ambiguous.set(spelling, count);
  }

  const reviewedByKey = new Map([...reviewed].map(([k, v]) => [normalizeAccountName(k), v.trim()] as const));

  return {
    size: { learned: learned.size, reviewed: reviewedByKey.size, ambiguous: ambiguous.size },
    resolve(sheetName: string): AliasDecision {
      const spelling = normalizeAccountName(sheetName);
      // An exact match always wins: a spelling that is already an Account is never redirected (that would move its orders).
      if (existingAccountNames.has(spelling)) return { kind: "none" };
      const fromFile = reviewedByKey.get(spelling);
      if (fromFile && normalizeAccountName(fromFile) !== spelling) return { kind: "alias", target: fromFile, origin: "reviewed" };
      const target = learned.get(spelling);
      if (target) return { kind: "alias", target, origin: "learned" };
      const targets = ambiguous.get(spelling);
      if (targets) return { kind: "ambiguous", targets };
      return { kind: "none" };
    },
  };
}

/**
 * Reads the reviewed alias file. Unset → empty. An unreadable or malformed
 * file throws (the sync then fails loudly rather than silently creating
 * duplicate Accounts). Never logs the file's contents (real customer names).
 */
export function loadReviewedAliases(path: string | undefined): Map<string, string> {
  if (!path) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("FMS_CUSTOMER_ALIASES_FILE could not be read as JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("FMS_CUSTOMER_ALIASES_FILE must be a JSON object of sheet spelling → account name");
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== "string" || !k.trim() || !v.trim()) throw new Error("FMS_CUSTOMER_ALIASES_FILE entries must be non-empty strings");
    out.set(k, v);
  }
  return out;
}
