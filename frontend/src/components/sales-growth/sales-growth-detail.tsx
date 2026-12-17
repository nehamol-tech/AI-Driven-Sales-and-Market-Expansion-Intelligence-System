import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  CircleHelp,
  Info,
  ListChecks,
  Minus,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type {
  ComparablePeriodAnalysisDTO,
  ComparablePeriodSummaryDTO,
  KpiExplanationNarrative,
  ProductQuantityDTO,
  SalesDayDTO,
  SalesGrowthBasisDTO,
} from "@ai-sales/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DailyComparisonChart } from "@/components/sales-growth/daily-comparison-chart";
import { cn, formatCurrency, formatNumber } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

function monthName(monthKey: string, withYear = true): string {
  return new Date(`${monthKey}-01T00:00:00Z`).toLocaleString("en-IN", {
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/** "2026-12-01".."2026-12-04" → "1–4 Dec 2026". */
export function periodLabel(from: string, to: string): string {
  const month = monthName(to.slice(0, 7));
  const a = Number(from.slice(8, 10));
  const b = Number(to.slice(8, 10));
  return a === b ? `${b} ${month}` : `${a}–${b} ${month}`;
}

/** "2026-12-04" → "Fri, 4 Dec". */
function dayLabel(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function signedCurrency(value: string | number): string {
  const n = Number(value);
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatCurrency(Math.abs(n))}`;
}

function signedPercent(value: number, digits = 2): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function pctChange(current: number, previous: number): number | null {
  return previous === 0 ? null : Math.round(((current - previous) / previous) * 10000) / 100;
}

function quantityText(q: ProductQuantityDTO[]): string {
  if (q.length === 0) return "—";
  return q.map((x) => `${formatNumber(x.quantity)}${x.unit ? ` ${x.unit}` : ""}`).join(", ");
}

function toneOf(n: number | null): string {
  if (n === null || n === 0) return "text-muted-foreground";
  return n > 0 ? "text-emerald-400" : "text-destructive";
}

/* ------------------------------------------------------------------ */
/* Small building blocks                                               */
/* ------------------------------------------------------------------ */

function Stat({ label, value, sub, className }: { label: string; value: React.ReactNode; sub?: React.ReactNode; className?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className={cn("mt-1 text-xl font-semibold tracking-tight", className)}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

/** A KPI shown for both periods, with the change between them. */
function PairStat({ label, current, previous, format }: { label: string; current: number | null; previous: number | null; format: (n: number) => string }) {
  const change = current !== null && previous !== null ? pctChange(current, previous) : null;
  return (
    <Stat
      label={label}
      value={current === null ? "—" : format(current)}
      sub={
        <>
          vs {previous === null ? "—" : format(previous)}
          {change !== null ? <span className={cn("ml-1 font-medium", toneOf(change))}>({signedPercent(change)})</span> : null}
        </>
      }
    />
  );
}

function DayBox({ title, day }: { title: string; day: SalesDayDTO | null }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{title}</p>
      {day ? (
        <>
          <p className="mt-1 text-lg font-semibold">{formatCurrency(day.sales)}</p>
          <p className="text-xs text-muted-foreground">
            {dayLabel(day.date)} · {formatNumber(day.orders)} order{day.orders === 1 ? "" : "s"}
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">No days to compare yet</p>
      )}
    </div>
  );
}

function SectionCard({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

export function WarningsBox({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <section className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4" role="alert">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
        <AlertTriangle className="h-4 w-4" />
        Check before relying on these numbers
      </h2>
      <ul className="list-disc space-y-1.5 pl-5 text-sm">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </section>
  );
}

function summaryNumbers(s: ComparablePeriodSummaryDTO) {
  return {
    sales: Number(s.sales),
    orders: s.orders,
    aov: s.averageOrderValue === null ? null : Number(s.averageOrderValue),
    daily: Number(s.averageDailySales),
    customers: s.customers,
  };
}

export function ComparablePeriodSection({ data }: { data: ComparablePeriodAnalysisDTO }) {
  const cur = summaryNumbers(data.current);
  const prev = summaryNumbers(data.previous);
  const curLabel = periodLabel(data.current.from, data.current.to);
  const prevLabel = periodLabel(data.previous.from, data.previous.to);
  const GrowthIcon = data.growthPct === null || data.growthPct === 0 ? Minus : data.growthPct > 0 ? TrendingUp : TrendingDown;
  const nv = data.newVsRepeat;

  return (
    <div className="space-y-4">
      <SectionCard
        title={`Comparable period: ${curLabel} vs ${prevLabel}`}
        description={
          <>
            Completed days of this month against the same days of last month
            {data.current.days !== data.previous.days ? ` (${data.current.days} vs ${data.previous.days} days — last month is shorter)` : ` (${data.current.days} days each)`}.
            Growth = (current − previous) ÷ previous × 100.
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={`Sales, ${curLabel}`} value={formatCurrency(data.current.sales)} sub={`${formatNumber(cur.orders)} orders`} />
          <Stat label={`Sales, ${prevLabel}`} value={formatCurrency(data.previous.sales)} sub={`${formatNumber(prev.orders)} orders`} />
          <Stat label="Increase / decrease" value={signedCurrency(data.difference)} className={toneOf(Number(data.difference))} />
          <Stat
            label="Growth"
            className={toneOf(data.growthPct)}
            value={
              data.growthPct === null ? (
                <span className="text-base text-muted-foreground">Not computable — no sales last month</span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <GrowthIcon className="h-4 w-4" />
                  {signedPercent(data.growthPct)}
                </span>
              )
            }
          />
          <PairStat label="Orders" current={cur.orders} previous={prev.orders} format={formatNumber} />
          <PairStat label="Average order value" current={cur.aov} previous={prev.aov} format={(n) => formatCurrency(n)} />
          <PairStat label="Average daily sales" current={cur.daily} previous={prev.daily} format={(n) => formatCurrency(n)} />
          <Stat
            label={`Today so far (${dayLabel(data.today.date)})`}
            value={formatCurrency(data.today.sales)}
            sub={`${formatNumber(data.today.orders)} orders · ${data.includesToday ? "included; today is still in progress" : "no sales synced for today yet"}`}
          />
        </div>
      </SectionCard>

      {data.days.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <SectionCard title="Daily sales" description="Each day of this month next to the same day of last month.">
            <DailyComparisonChart days={data.days} metric="sales" currentLabel={curLabel} previousLabel={prevLabel} />
          </SectionCard>
          <SectionCard title="Daily orders" description="Number of bills dispatched each day.">
            <DailyComparisonChart days={data.days} metric="orders" currentLabel={curLabel} previousLabel={prevLabel} />
          </SectionCard>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title="Highest and lowest sales days" description="Days with no bills count as ₹0.">
          <div className="grid grid-cols-2 gap-3">
            <DayBox title={`Highest, ${curLabel}`} day={data.highestDay.current} />
            <DayBox title={`Highest, ${prevLabel}`} day={data.highestDay.previous} />
            <DayBox title={`Lowest, ${curLabel}`} day={data.lowestDay.current} />
            <DayBox title={`Lowest, ${prevLabel}`} day={data.lowestDay.previous} />
          </div>
        </SectionCard>

        <SectionCard title="New vs repeat customers" description="New = first-ever order falls in the period; repeat = ordered before it.">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                <TableHead className="text-right">Customers</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Sales</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(
                [
                  ["New", curLabel, nv.current.new],
                  ["Repeat", curLabel, nv.current.repeat],
                  ["New", prevLabel, nv.previous.new],
                  ["Repeat", prevLabel, nv.previous.repeat],
                ] as const
              ).map(([kind, label, s]) => (
                <TableRow key={`${kind}-${label}`}>
                  <TableCell>
                    <span className="font-medium">{kind}</span> <span className="text-xs text-muted-foreground">{label}</span>
                  </TableCell>
                  <TableCell className="text-right">{formatNumber(s.customers)}</TableCell>
                  <TableCell className="text-right">{formatNumber(s.orders)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(s.sales)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
      </div>

      <SectionCard
        title="Customer-wise sales contribution"
        description={`Sorted by sales in ${curLabel}. Share = the customer's part of this period's total. Showing ${data.customers.rows.length} of ${data.customers.total} customers.`}
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead className="text-right">{curLabel}</TableHead>
                <TableHead className="text-right">{prevLabel}</TableHead>
                <TableHead className="text-right">Change</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Share</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.customers.rows.map((c) => (
                <TableRow key={`${c.accountId ?? c.name}`}>
                  <TableCell className="max-w-[16rem]">
                    {c.accountId ? (
                      <Link href={`/leads/accounts/${c.accountId}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                    ) : (
                      <span className="font-medium">{c.name}</span>
                    )}
                    {c.isNew ? (
                      <Badge variant="secondary" className="ml-2">
                        New
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">{formatCurrency(c.currentSales)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(c.previousSales)}</TableCell>
                  <TableCell className={cn("text-right", toneOf(Number(c.change)))}>{signedCurrency(c.change)}</TableCell>
                  <TableCell className="text-right">
                    {formatNumber(c.currentOrders)} <span className="text-xs text-muted-foreground">vs {formatNumber(c.previousOrders)}</span>
                  </TableCell>
                  <TableCell className="text-right">{c.shareOfCurrentPct.toFixed(2)}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </SectionCard>

      <SectionCard
        title="Top products and product-wise contribution"
        description={
          <>
            Products as written in the FMS &quot;Product &amp; Qty&quot; column, ranked by how many of this period&apos;s bills include them. A bill
            has one amount for all its products and no per-product price, so exact rupee sales per product aren&apos;t available.
            &quot;Value of bills incl. it&quot; counts a multi-product bill under each of its products (it doesn&apos;t add up to total sales);
            &quot;Single-product bills&quot; is exact. Showing {data.products.rows.length} of {data.products.total} products.
          </>
        }
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Bills</TableHead>
                <TableHead className="text-right">Share of bills</TableHead>
                <TableHead className="text-right">Quantity</TableHead>
                <TableHead className="text-right">Value of bills incl. it</TableHead>
                <TableHead className="text-right">Single-product bills</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.products.rows.map((p) => (
                <TableRow key={p.product}>
                  <TableCell className="font-medium">{p.product}</TableCell>
                  <TableCell className="text-right">
                    {formatNumber(p.currentBills)} <span className="text-xs text-muted-foreground">vs {formatNumber(p.previousBills)}</span>
                  </TableCell>
                  <TableCell className="text-right">{p.shareOfCurrentBillsPct.toFixed(2)}%</TableCell>
                  <TableCell className="text-right">
                    {quantityText(p.currentQuantity)} <span className="block text-xs text-muted-foreground">vs {quantityText(p.previousQuantity)}</span>
                  </TableCell>
                  <TableCell className="text-right">
                    {formatCurrency(p.currentBillValue)} <span className="block text-xs text-muted-foreground">vs {formatCurrency(p.previousBillValue)}</span>
                  </TableCell>
                  <TableCell className="text-right">{formatCurrency(p.currentSingleProductSales)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </SectionCard>
    </div>
  );
}

export function AiExplanationSection({
  narrative,
  facts,
  isLoading,
  error,
}: {
  narrative: KpiExplanationNarrative | undefined;
  facts: string[];
  isLoading: boolean;
  error: string | null;
}) {
  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4 text-primary" />
          Why sales changed
        </CardTitle>
        {narrative ? (
          narrative.method === "AI" ? (
            <Badge variant="secondary">AI explanation</Badge>
          ) : (
            <Badge
              variant="outline"
              title="The AI provider was unavailable or its answer failed validation, so this summary was written from the verified facts by a fixed template."
            >
              Rule-based summary
            </Badge>
          )
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : error ? (
          <p className="text-sm text-muted-foreground">{error}</p>
        ) : narrative ? (
          <>
            <p className="text-sm leading-relaxed">{narrative.summary}</p>
            {facts.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  Verified facts
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {facts.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {narrative.possibleReasons.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <CircleHelp className="h-4 w-4" />
                  Possible explanations <span className="text-xs font-normal text-muted-foreground">(not verified)</span>
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {narrative.possibleReasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {narrative.recommendations.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <ListChecks className="h-4 w-4" />
                  Recommended actions
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {narrative.recommendations.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The existing completed-month growth (revenue analytics), shown separately from the comparable period. */
export function CompletedMonthsSection({ growthPct, basis }: { growthPct: number | null; basis: SalesGrowthBasisDTO | null }) {
  const span = (keys: string[]) =>
    keys.length === 0 ? "" : keys.length === 1 ? monthName(keys[0]) : `${monthName(keys[0], false)} – ${monthName(keys[keys.length - 1])}`;
  return (
    <SectionCard
      title="Monthly growth (completed months)"
      description="Average monthly sales of the completed months of this quarter vs the full quarter before. A month in progress is never counted."
    >
      {basis === null || growthPct === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Info className="h-4 w-4" />
          Not enough completed months of sales history to compare yet.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat label={`Average / month, ${span(basis.recentMonths.map((m) => m.monthKey))}`} value={formatCurrency(basis.recentAverage)} />
            <Stat label={`Average / month, ${span(basis.priorMonths.map((m) => m.monthKey))}`} value={formatCurrency(basis.priorAverage)} />
            <Stat label="Monthly growth" value={signedPercent(growthPct, 1)} className={toneOf(growthPct)} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead className="text-right">Sales</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead>Used as</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[
                ...basis.priorMonths.map((m) => ({ ...m, use: "Earlier quarter" })),
                ...basis.recentMonths.map((m) => ({ ...m, use: "Latest completed months" })),
              ].map((m) => (
                <TableRow key={m.monthKey}>
                  <TableCell>{monthName(m.monthKey)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(m.revenue)}</TableCell>
                  <TableCell className="text-right">{formatNumber(m.orderCount)}</TableCell>
                  <TableCell className="text-muted-foreground">{m.use}</TableCell>
                </TableRow>
              ))}
              {basis.ongoingMonth ? (
                <TableRow>
                  <TableCell className="flex items-center gap-1.5">
                    <CalendarClock className="h-3.5 w-3.5 text-amber-400" />
                    {monthName(basis.ongoingMonth.monthKey)}
                  </TableCell>
                  <TableCell className="text-right">{formatCurrency(basis.ongoingMonth.revenue)}</TableCell>
                  <TableCell className="text-right">{formatNumber(basis.ongoingMonth.orderCount)}</TableCell>
                  <TableCell className="text-amber-400">In progress (to {dayLabel(basis.ongoingMonth.throughDate)}) — not counted</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      )}
    </SectionCard>
  );
}
