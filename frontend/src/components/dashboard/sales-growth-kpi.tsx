import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { MonthToDateSalesDTO } from "@ai-sales/shared";
import { periodLabel } from "@/components/sales-growth/sales-growth-detail";
import { cn, formatCurrency, formatNumber } from "@/lib/utils";

function signedPercent(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function orders(n: number): string {
  return `${formatNumber(n)} order${n === 1 ? "" : "s"}`;
}

function aov(value: string | null): string {
  return value === null ? "—" : formatCurrency(value);
}

/**
 * Main dashboard Sales Growth KPI, chosen automatically by the server: from
 * the 1st of this month to the latest synced sale date (never past today),
 * against the same calendar dates of last month.
 * growth = (this period − last period) ÷ last period × 100.
 */
export function SalesGrowthKpi({ v }: { v: MonthToDateSalesDTO }) {
  const diff = Number(v.difference);
  const direction = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const Icon = direction === "up" ? TrendingUp : direction === "down" ? TrendingDown : Minus;
  const tone = direction === "up" ? "text-emerald-400" : direction === "down" ? "text-destructive" : "text-muted-foreground";
  const sameDays = v.dayCount === v.previousDayCount;
  return (
    <div>
      <span className={cn("inline-flex items-center gap-1", tone)}>
        <Icon className="h-5 w-5" />
        {v.growthPct === null ? "Not computable" : signedPercent(v.growthPct)}
      </span>
      <p className={cn("mt-1 text-sm font-medium tracking-normal", tone)}>
        {direction === "up"
          ? "Sales increased vs the same dates last month"
          : direction === "down"
            ? "Sales decreased vs the same dates last month"
            : "Sales unchanged vs the same dates last month"}
      </p>
      <div className="mt-2 space-y-0.5 text-xs font-normal tracking-normal text-muted-foreground">
        <p>
          {periodLabel(v.current.from, v.current.to)} vs {periodLabel(v.previous.from, v.previous.to)}
          {sameDays ? ` (same ${v.dayCount} day${v.dayCount === 1 ? "" : "s"})` : ` (${v.dayCount} vs ${v.previousDayCount} days)`}
        </p>
        <p>
          {periodLabel(v.previous.from, v.previous.to)}:{" "}
          <span className="font-medium text-foreground">{formatCurrency(v.previous.sales)}</span> · {orders(v.previous.orders)} · avg {aov(v.previous.averageOrderValue)}
        </p>
        <p>
          {periodLabel(v.current.from, v.current.to)}:{" "}
          <span className="font-medium text-foreground">{formatCurrency(v.current.sales)}</span> · {orders(v.current.orders)} · avg {aov(v.current.averageOrderValue)}
        </p>
        <p>
          {diff >= 0 ? "Increase" : "Decrease"}:{" "}
          <span className={cn("font-medium", tone)}>
            {diff > 0 ? "+" : diff < 0 ? "−" : ""}
            {formatCurrency(Math.abs(diff))}
          </span>
        </p>
        {v.growthPct === null ? <p>No sales on those days last month, so there&apos;s no base for a percentage.</p> : null}
        <p>
          {v.includesToday
            ? `Includes today so far (${formatCurrency(v.today.sales)}, ${orders(v.today.orders)}) — today is still in progress`
            : "No sales synced for today yet — the dates move forward automatically as new FMS sales sync"}
        </p>
      </div>
    </div>
  );
}
