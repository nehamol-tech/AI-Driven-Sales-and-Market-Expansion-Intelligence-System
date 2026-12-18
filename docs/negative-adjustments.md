# FMS negative bill adjustments — what is needed before enabling

Status: **`FMS_NEGATIVE_ADJUSTMENTS_ENABLED=false` (unchanged).** This document only lists what must happen before it can be turned on.

## Current behaviour (flag off)

- A row in "FMS Response" with a **negative Bill Amount** fails validation ("must be a non-negative number").
- It is counted as a failed row and listed in the sync report. It is **not** imported, and it does **not** change the bill it refers to.
- Sales totals therefore count every positive bill at its full amount. A reversal recorded as a negative row is **not subtracted**.
- Cancelled bills ("CANCELLED" with a blank Bill Amount) are a separate mechanism. They are handled already and are unaffected by this flag.

## What the flag would do (already implemented and unit-tested, never run on real data)

- Each negative row is grouped with the bill that has the **same Bill No.**
- The adjustment is applied only when:
  - that Bill No. has exactly **one** positive original row; and
  - the adjustment's customer is blank or the same customer (ignoring case and punctuation).
- The bill's `orderValue` becomes the **net** amount. The original Bill Amount and each adjustment (timestamp and amount) are kept in `metadata.fms`.
- These cases are **reported, never guessed**:
  - no original bill;
  - several originals;
  - a different customer;
  - adjustments larger than the bill (net below zero).
- Nothing is deleted. No separate negative SalesRecord is created, so an adjustment cannot be counted twice. A cancelled bill is not netted.

## Data needed

1. **Confirmation of the business rule** from whoever maintains the FMS sheet:
   - Does a negative Bill Amount always mean a reversal or credit against the bill with the same Bill No.?
   - Is it ever used for anything else, such as a discount on a different bill, a credit note with its own number, or a data-entry correction?
2. **The real negative rows.** A read-only list of every negative row currently in "FMS Response", with:
   - Bill No., timestamp, customer and amount;
   - whether a matching original exists.
3. **Expected results from the finance side.** For a sample of affected bills, the net amount accounting expects, so the computed net can be checked against it.
4. **The sale date.** The month an adjustment should count in. The implementation nets it into the original bill, so it counts in the original's dispatch month. If finance books reversals in the month they occur, the design must change before enabling.

## Steps and approvals

1. **Dry run.** Run the history sync with `dryRun: true, applyAdjustments: true` (admin only, writes nothing). Review:
   - the bills that would be adjusted, with original, adjustment and net amounts;
   - every unapplied adjustment and its reason;
   - the change to monthly sales totals.
2. **Reconcile.** Run the 351-check reconciliation against the dry-run figures, and compare the affected months with finance's numbers.
3. **Approval.** Written approval of the dry-run report, by you and by finance.
4. **Backup.** Take a database backup immediately before enabling.
5. **Enable.**
   - Set `FMS_NEGATIVE_ADJUSTMENTS_ENABLED=true` in the deployment environment only. This is a configuration change: it needs your separate approval, plus a restart.
   - Run one sync.
   - Re-run the reconciliation.
   - Confirm that the totals match the approved dry-run report exactly.
6. **Rollback.**
   - Set the flag back to `false` and run a sync.
   - Bills whose net differs from the sheet's Bill Amount are expected to be rewritten to the original amount, because the sheet itself is unchanged. Confirm this with a dry run (flag off) before relying on it.
   - Verify with the reconciliation.

## Risks until then

Monthly totals overstate sales by the value of any reversals recorded as negative rows. Those rows are visible in the sync report as failed rows, so the gap can be quantified, but it is not subtracted automatically.
