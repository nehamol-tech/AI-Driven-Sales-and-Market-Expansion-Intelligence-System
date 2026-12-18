"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { BiChartDTO } from "@ai-sales/shared";
import { formatAxisINR, formatValue } from "./format";

const tooltipStyle = {
  backgroundColor: "hsl(var(--popover))",
  border: "1px solid hsl(var(--border))",
  borderRadius: 6,
  fontSize: 12,
  color: "hsl(var(--popover-foreground))",
};

/** Plots exactly the figures in the answer — the chart data comes from the same query as the numbers. */
export function AnswerChart({ chart }: { chart: BiChartDTO }) {
  const s = chart.series[0];
  const axis = { tickLine: false, axisLine: false, tick: { fill: "var(--text-secondary)", fontSize: 11 } };
  const tooltip = (
    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [formatValue(v, s.unit), s.label]} cursor={{ fill: "hsl(var(--muted) / 0.4)" }} />
  );
  const longLabels = chart.data.some((d) => String(d[chart.xKey] ?? "").length > 12);
  return (
    <div className="h-64 w-full" aria-label={`${s.label} chart`}>
      <ResponsiveContainer width="100%" height="100%">
        {chart.type === "line" ? (
          <LineChart data={chart.data} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
            <CartesianGrid stroke="var(--gridline)" vertical={false} />
            <XAxis dataKey={chart.xKey} {...axis} minTickGap={16} />
            <YAxis {...axis} tickFormatter={formatAxisINR} width={64} />
            {tooltip}
            <Line type="monotone" dataKey={s.key} stroke="var(--series-1)" strokeWidth={2} dot={{ r: 3 }} />
          </LineChart>
        ) : (
          <BarChart data={chart.data} margin={{ top: 8, right: 12, bottom: longLabels ? 48 : 4, left: 4 }}>
            <CartesianGrid stroke="var(--gridline)" vertical={false} />
            <XAxis dataKey={chart.xKey} {...axis} interval={0} angle={longLabels ? -30 : 0} textAnchor={longLabels ? "end" : "middle"} height={longLabels ? 60 : 30} tickFormatter={(v: string) => (v.length > 22 ? `${v.slice(0, 21)}…` : v)} />
            <YAxis {...axis} tickFormatter={formatAxisINR} width={64} />
            {tooltip}
            <Bar dataKey={s.key} fill="var(--series-1)" radius={[3, 3, 0, 0]} maxBarSize={48} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
