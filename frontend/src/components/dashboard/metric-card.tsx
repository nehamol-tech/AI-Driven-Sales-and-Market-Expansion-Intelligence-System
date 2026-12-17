import * as React from "react";
import type { MetricValue } from "@ai-sales/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface MetricCardProps<T> {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  metric: MetricValue<T> | undefined;
  format: (value: T) => React.ReactNode;
  isLoading?: boolean;
  hint?: string;
  className?: string;
  /** Makes the whole card a button (e.g. to open the KPI explanation). */
  onClick?: () => void;
  /** Small print under the value (e.g. which periods are compared); shown only with a value. */
  footer?: React.ReactNode;
}

export function MetricCard<T>({
  label,
  icon: Icon,
  metric,
  format,
  isLoading,
  hint,
  className,
  onClick,
  footer,
}: MetricCardProps<T>) {
  const interactive = onClick !== undefined;
  return (
    <Card
      className={cn(
        "overflow-hidden",
        interactive &&
          "group cursor-pointer transition-colors hover:border-primary/50 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
      {...(interactive
        ? {
            role: "button",
            tabIndex: 0,
            "aria-label": `Explain ${label}`,
            onClick,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            },
          }
        : {})}
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
        {Icon ? <Icon className="h-4 w-4 text-muted-foreground" /> : null}
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="h-8 w-24 animate-pulse rounded bg-muted" />
        ) : metric?.status === "ok" ? (
          <>
            <div className="text-3xl font-semibold tracking-tight">
              {format(metric.value)}
            </div>
            {footer}
          </>
        ) : (
          <div>
            <div className="text-lg font-medium text-muted-foreground">
              Insufficient data yet
            </div>
            {hint ? (
              <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
            ) : null}
          </div>
        )}
        {interactive ? (
          <p className="mt-2 text-xs font-medium text-primary opacity-70 transition-opacity group-hover:opacity-100">
            Why this number? →
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
