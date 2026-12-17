"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ComparableDayDTO } from "@ai-sales/shared";
import { formatCurrency, formatNumber } from "@/lib/utils";
import "@/styles/chart-theme.css";

export interface DailyPoint {
  day: number;
  current: number;
  previous: number | null;
  currentDate: string;
  previousDate: string | null;
}

/** Day N of this month next to day N of last month; previous is null past the end of a shorter last month. */
export function toDailyPoints(days: ComparableDayDTO[], metric: "sales" | "orders"): DailyPoint[] {
  return days.map((d) => ({
    day: d.day,
    current: metric === "sales" ? Number(d.currentSales) : d.currentOrders,
    previous: metric === "sales" ? (d.previousSales === null ? null : Number(d.previousSales)) : d.previousOrders,
    currentDate: d.currentDate,
    previousDate: d.previousDate,
  }));
}

function shortDate(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Grouped bars per day of the month: this month (wine accent) vs last month (neutral). */
export function DailyComparisonChart({
  days,
  metric,
  currentLabel,
  previousLabel,
}: {
  days: ComparableDayDTO[];
  metric: "sales" | "orders";
  currentLabel: string;
  previousLabel: string;
}) {
  const data = toDailyPoints(days, metric);
  const fmt = (v: number) => (metric === "sales" ? formatCurrency(v) : formatNumber(v));
  return (
    <div className="viz-root h-64 w-full" role="img" aria-label={`Daily ${metric === "sales" ? "sales" : "order count"}, ${currentLabel} vs ${previousLabel}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 4, left: 8 }} barGap={2}>
          <CartesianGrid stroke="var(--gridline)" vertical={false} />
          <XAxis
            dataKey="day"
            tickFormatter={(d: number) => `Day ${d}`}
            tickLine={false}
            axisLine={false}
            tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
          />
          <YAxis
            tickFormatter={(v: number) => fmt(v)}
            tickLine={false}
            axisLine={false}
            width={metric === "sales" ? 90 : 36}
            allowDecimals={false}
            tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
          />
          <Tooltip
            cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
            formatter={(value: number, name: string, item: { payload?: DailyPoint }) => {
              const p = item.payload;
              const date = name === "current" ? p?.currentDate : p?.previousDate;
              return [fmt(value), date ? shortDate(date) : name === "current" ? currentLabel : previousLabel];
            }}
            labelFormatter={(d: number) => `Day ${d}`}
            contentStyle={{
              backgroundColor: "hsl(var(--popover))",
              border: "1px solid hsl(var(--border))",
              borderRadius: 6,
              fontSize: 12,
              color: "hsl(var(--popover-foreground))",
            }}
          />
          <Legend
            formatter={(name: string) => (name === "current" ? currentLabel : previousLabel)}
            wrapperStyle={{ fontSize: 12, color: "var(--text-secondary)" }}
          />
          <Bar dataKey="previous" fill="var(--series-1)" fillOpacity={0.55} radius={[3, 3, 0, 0]} maxBarSize={28} />
          <Bar dataKey="current" fill="var(--series-2)" radius={[3, 3, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
