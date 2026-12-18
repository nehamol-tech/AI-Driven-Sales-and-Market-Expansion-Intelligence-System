import { AlertTriangle, XCircle } from "lucide-react";
import type { DataFreshnessDTO } from "@ai-sales/shared";
import { cn, formatDate } from "@/lib/utils";
import { importSummary } from "@/hooks/use-sync-status";

/** If the last FMS sync is older than this, the freshness line turns into a warning. */
export const SYNC_STALE_MS = 30 * 60_000;

function istTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

const RESTRICTED_NOTE = "Row details are visible to managers and admins.";

/**
 * Last successful FMS sync, latest sale on file and how sales are dated —
 * shown wherever sales figures are. A failed sync and sheet rows the sync
 * couldn't import are shown here too, never only in the server log.
 */
export function DataFreshness({ freshness, now = Date.now() }: { freshness: DataFreshnessDTO | undefined; now?: number }) {
  if (!freshness) return null;
  const syncedAt = freshness.lastFmsSyncAt;
  const stale = !syncedAt || now - new Date(syncedAt).getTime() > SYNC_STALE_MS;
  const error = freshness.syncError;
  const noticeCount = freshness.rowNoticeCount ?? freshness.rowNotices.length;
  return (
    <div className="space-y-1">
      {error ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-destructive" role="alert">
          <XCircle className="h-3.5 w-3.5" />
          <span>
            FMS sync failed at {istTime(error.at)} IST: {error.message}.{" "}
            {syncedAt ? `Figures are as of the last successful sync (${istTime(syncedAt)} IST).` : "No sync has succeeded since the server started."}
          </span>
        </p>
      ) : null}
      <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs", stale && !error ? "text-amber-400" : "text-muted-foreground")}>
        {stale && !error ? <AlertTriangle className="h-3.5 w-3.5" /> : null}
        <span>
          {syncedAt ? `Last successful FMS sync ${istTime(syncedAt)} IST` : "No FMS sync has finished since the server started — figures may be out of date"}
          {syncedAt && stale ? " — figures may be out of date" : ""}
        </span>
        {freshness.lastImport ? (
          <span>
            · Last import {istTime(freshness.lastImport.at)} IST: {importSummary(freshness.lastImport)}
          </span>
        ) : null}
        {freshness.latestSaleDate ? <span>· Latest sale dated {formatDate(freshness.latestSaleDate)}</span> : null}
        <span>· {freshness.saleDateBasis}</span>
      </p>
      {freshness.rowsNotSynced > 0 ? (
        <details className="text-xs text-amber-400">
          <summary className="cursor-pointer">
            {freshness.rowsNotSynced} FMS sheet row{freshness.rowsNotSynced === 1 ? "" : "s"} can&apos;t be synced until completed in the sheet
          </summary>
          {freshness.rowDetailsRestricted ? (
            <p className="mt-1 pl-5 text-muted-foreground">{RESTRICTED_NOTE}</p>
          ) : (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {freshness.rowProblems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </details>
      ) : null}
      {noticeCount > 0 ? (
        <details className="text-xs text-amber-400">
          <summary className="cursor-pointer">
            {noticeCount} bill{noticeCount === 1 ? " has" : "s have"} no Customer Name in the FMS sheet — counted in sales; fill in the name to assign the customer
          </summary>
          {freshness.rowDetailsRestricted ? (
            <p className="mt-1 pl-5 text-muted-foreground">{RESTRICTED_NOTE}</p>
          ) : (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {freshness.rowNotices.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </details>
      ) : null}
    </div>
  );
}
