import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FmsImportDTO, FmsSyncStatusDTO } from "@ai-sales/shared";
import { apiGet } from "@/lib/api-client";
import { toast } from "@/components/ui/use-toast";

export const SYNC_STATUS_KEY = ["sync-status"] as const;
/** How often every page checks whether an FMS sync has brought in new data. */
export const SYNC_STATUS_POLL_MS = 30_000;

/** "40 new bills imported" / "2 bills updated, 1 cancelled" — what a sync changed. */
export function importSummary(i: Pick<FmsImportDTO, "inserted" | "updated" | "cancelled">): string {
  const parts: string[] = [];
  if (i.inserted > 0) parts.push(`${i.inserted} new bill${i.inserted === 1 ? "" : "s"} imported`);
  if (i.updated > 0) parts.push(`${i.updated} bill${i.updated === 1 ? "" : "s"} updated`);
  if (i.cancelled > 0) parts.push(`${i.cancelled} cancelled`);
  return parts.join(", ") || "no changes";
}

/**
 * Whether a sync changed stored sales since the page last looked. The first
 * status seen only sets the baseline: data loaded with the page is already
 * current, so nothing is refetched just for opening it.
 */
export function syncBroughtNewData(seen: string | null | undefined, next: FmsSyncStatusDTO | undefined): boolean {
  if (seen === undefined || !next?.lastImport) return false;
  return next.lastImport.at !== seen;
}

/**
 * Mounted once in the dashboard layout: polls the FMS sync status and, when a
 * sync has imported, changed or cancelled bills, refetches every query on
 * every page (KPIs, charts, customers, products, reports) — no page reload.
 */
export function useSyncAutoRefresh(enabled: boolean) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: SYNC_STATUS_KEY,
    queryFn: () => apiGet<FmsSyncStatusDTO>("/dashboard/sync-status"),
    refetchInterval: SYNC_STATUS_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: 0,
    enabled,
  });
  const seen = React.useRef<string | null | undefined>(undefined);

  React.useEffect(() => {
    const data = status.data;
    if (!data) return;
    if (syncBroughtNewData(seen.current, data)) {
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== SYNC_STATUS_KEY[0] });
      toast({ title: "Sales data updated", description: `FMS sync: ${importSummary(data.lastImport!)}. Figures refreshed.` });
    }
    seen.current = data.lastImport?.at ?? null;
  }, [status.data, queryClient]);

  return status;
}
