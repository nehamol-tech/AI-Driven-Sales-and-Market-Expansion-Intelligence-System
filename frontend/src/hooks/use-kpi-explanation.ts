import { useQuery } from "@tanstack/react-query";
import type { KpiExplanationDTO, KpiKey } from "@ai-sales/shared";
import { apiGet } from "@/lib/api-client";

/**
 * Explanation for one dashboard KPI card. Disabled until a card is clicked
 * (`kpi` null), so nothing is fetched or generated on page load.
 */
export function useKpiExplanation(kpi: KpiKey | null) {
  return useQuery({
    queryKey: ["dashboard", "kpi-explanation", kpi],
    queryFn: () => apiGet<KpiExplanationDTO>(`/dashboard/kpi-explanations/${kpi}`),
    enabled: kpi !== null,
    staleTime: 5 * 60_000,
  });
}
