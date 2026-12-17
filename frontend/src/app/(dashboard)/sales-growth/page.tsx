"use client";

import { useComparableSalesGrowth } from "@/hooks/use-sales-growth";
import { useRevenueAnalytics } from "@/hooks/use-revenue-analytics";
import { useKpiExplanation } from "@/hooks/use-kpi-explanation";
import { DataFreshness } from "@/components/dashboard/data-freshness";
import {
  AiExplanationSection,
  ComparablePeriodSection,
  CompletedMonthsSection,
  WarningsBox,
  periodLabel,
} from "@/components/sales-growth/sales-growth-detail";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client";

/**
 * Sales Growth in detail: the comparable period (the 1st of this month to the latest sale date
 * vs the same days last month) and, separately, the completed-month growth.
 * Every figure comes from the synced FMS sales records; the sheet is only read.
 */
export default function SalesGrowthPage() {
  const comparable = useComparableSalesGrowth();
  const revenue = useRevenueAnalytics();
  // The same explanation as the dashboard's Sales growth card (cached server-side).
  const explanation = useKpiExplanation("month-to-date");
  const data = comparable.data;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Revenue</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Sales Growth</h1>
        {data ? (
          <p className="text-sm text-muted-foreground">
            Comparing {periodLabel(data.current.from, data.current.to)} with {periodLabel(data.previous.from, data.previous.to)} (same dates, chosen automatically from the latest synced sale)
          </p>
        ) : null}
        <DataFreshness freshness={data?.dataFreshness} />
      </div>

      {comparable.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : comparable.isError || !data ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {comparable.error instanceof ApiError ? comparable.error.message : "Unable to load the sales comparison."}
          </p>
          <Button variant="outline" size="sm" onClick={() => comparable.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <WarningsBox warnings={data.warnings} />
          <ComparablePeriodSection data={data} />
        </>
      )}

      <AiExplanationSection
        narrative={explanation.data?.explanation}
        facts={explanation.data?.verifiedFacts ?? []}
        isLoading={explanation.isLoading}
        error={explanation.isError ? (explanation.error instanceof ApiError ? explanation.error.message : "Couldn't load the explanation.") : null}
      />

      {revenue.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <CompletedMonthsSection
          growthPct={revenue.data?.growthRatePercent.status === "ok" ? revenue.data.growthRatePercent.value : null}
          basis={revenue.data?.growthBasis ?? null}
        />
      )}
    </div>
  );
}
