import { useQuery } from "@tanstack/react-query";
import type { DashboardOverviewDTO } from "@ai-sales/shared";
import { apiGet } from "@/lib/api-client";

export function useDashboardOverview() {
  return useQuery({
    queryKey: ["dashboard", "overview"],
    queryFn: () => apiGet<DashboardOverviewDTO>("/dashboard/overview"),
    staleTime: 30_000,
    // The FMS sync runs every 5 minutes; a cheap re-check every minute shows new bills and sync status promptly (paused while the tab is hidden).
    refetchInterval: 60_000,
  });
}
