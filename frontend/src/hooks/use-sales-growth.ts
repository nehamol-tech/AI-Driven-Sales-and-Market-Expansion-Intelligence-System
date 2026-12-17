import { useQuery } from "@tanstack/react-query";
import type { ComparablePeriodAnalysisDTO } from "@ai-sales/shared";
import { apiGet } from "@/lib/api-client";

/** The 1st of this month to the latest sale date vs the same dates last month, in detail (Sales Growth page). */
export function useComparableSalesGrowth() {
  return useQuery({
    queryKey: ["dashboard", "sales-growth", "comparable"],
    queryFn: () => apiGet<ComparablePeriodAnalysisDTO>("/dashboard/sales-growth/comparable"),
    staleTime: 60_000,
    refetchInterval: 2 * 60_000,
  });
}
