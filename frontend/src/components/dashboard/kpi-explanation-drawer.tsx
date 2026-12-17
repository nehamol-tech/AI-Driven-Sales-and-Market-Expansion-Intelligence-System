"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  CircleHelp,
  Info,
  ListChecks,
  Minus,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type { KpiCellFormat, KpiExplanationDTO, KpiFigure, KpiKey, KpiSupportingTable } from "@ai-sales/shared";
import { useKpiExplanation } from "@/hooks/use-kpi-explanation";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError } from "@/lib/api-client";
import { cn, formatCurrency, formatNumber } from "@/lib/utils";

function formatCell(value: string | number | null | undefined, format: KpiCellFormat): string {
  if (value === null || value === undefined || value === "") return "—";
  if (format === "currency") return formatCurrency(value);
  if (format === "number") return formatNumber(Number(value));
  if (format === "percent") return `${value}%`;
  return String(value);
}

function SectionTitle({ icon: Icon, children, className }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode; className?: string }) {
  return (
    <h3 className={cn("flex items-center gap-2 text-sm font-semibold", className)}>
      <Icon className="h-4 w-4" />
      {children}
    </h3>
  );
}

function FigureBox({ figure, note }: { figure: KpiFigure; note?: string | null }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{figure.label}</p>
      {figure.value === null ? (
        <p className="mt-1 text-sm font-medium text-muted-foreground">Not available</p>
      ) : (
        <p className="mt-1 text-xl font-semibold tracking-tight">{formatCell(figure.value, figure.format)}</p>
      )}
      {note ? <p className="mt-1 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function ChangeBox({ dto }: { dto: KpiExplanationDTO }) {
  const { changePct, direction } = dto;
  const Icon = direction === "increased" ? TrendingUp : direction === "decreased" ? TrendingDown : Minus;
  const tone = direction === "increased" ? "text-emerald-400" : direction === "decreased" ? "text-destructive" : "text-muted-foreground";
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">Change</p>
      {changePct === null ? (
        <p className="mt-1 text-sm font-medium text-muted-foreground">Not available</p>
      ) : (
        <p className={cn("mt-1 inline-flex items-center gap-1 text-xl font-semibold tracking-tight", tone)}>
          <Icon className="h-4 w-4" />
          {changePct > 0 ? "+" : ""}
          {changePct}%
        </p>
      )}
      <p className="mt-1 text-xs capitalize text-muted-foreground">{direction === "unknown" ? "Direction unknown" : direction}</p>
    </div>
  );
}

function SupportingTable({ table }: { table: KpiSupportingTable }) {
  const hasLinks = table.rows.some((r) => r.href);
  return (
    <div className="space-y-2">
      <div>
        <p className="text-sm font-medium">{table.title}</p>
        {table.description ? <p className="text-xs text-muted-foreground">{table.description}</p> : null}
      </div>
      {table.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{table.emptyMessage}</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  {table.columns.map((c) => (
                    <TableHead key={c.key} className={cn("whitespace-nowrap", c.format === "currency" || c.format === "number" || c.format === "percent" ? "text-right" : "")}>
                      {c.label}
                    </TableHead>
                  ))}
                  {hasLinks ? <TableHead className="w-10" /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {table.rows.map((row, i) => (
                  <TableRow key={i}>
                    {table.columns.map((c) => {
                      const numeric = c.format === "currency" || c.format === "number" || c.format === "percent";
                      const raw = row.cells[c.key];
                      const negative = c.key === "change" && typeof raw === "number" && raw < 0;
                      const positive = c.key === "change" && typeof raw === "number" && raw > 0;
                      return (
                        <TableCell
                          key={c.key}
                          className={cn(
                            "max-w-[220px] truncate",
                            numeric && "text-right tabular-nums",
                            negative && "text-destructive",
                            positive && "text-emerald-400"
                          )}
                          title={formatCell(raw, c.format)}
                        >
                          {positive ? "+" : ""}
                          {formatCell(raw, c.format)}
                        </TableCell>
                      );
                    })}
                    {hasLinks ? (
                      <TableCell className="text-right">
                        {row.href ? (
                          <Link href={row.href} className="inline-flex text-primary hover:underline" aria-label="Open details">
                            <ArrowRight className="h-4 w-4" />
                          </Link>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {table.totalRows > table.rows.length ? (
            <p className="text-xs text-muted-foreground">
              Showing {formatNumber(table.rows.length)} of {formatNumber(table.totalRows)}.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

export function ExplanationBody({ dto }: { dto: KpiExplanationDTO }) {
  const { explanation } = dto;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FigureBox figure={dto.current} />
        <FigureBox figure={dto.previous} />
        <ChangeBox dto={dto} />
      </div>
      {dto.previousUnavailableReason ? (
        <p className="-mt-3 text-xs text-muted-foreground">{dto.previousUnavailableReason}</p>
      ) : null}

      {/* Data warnings — incomplete periods, bills missing from the dashboard, unreadable sources */}
      {dto.warnings.length > 0 ? (
        <section className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4" role="alert">
          <SectionTitle icon={AlertTriangle} className="text-amber-400">
            Check before relying on this number
          </SectionTitle>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {dto.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Explanation (AI or rule-based) */}
      <section className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionTitle icon={Info}>What&apos;s happening</SectionTitle>
          {explanation.method === "AI" ? (
            <Badge variant="secondary">AI explanation</Badge>
          ) : (
            <Badge variant="outline" title="The AI provider was unavailable or its answer failed validation, so this summary was written from the verified facts by a fixed template.">
              Rule-based summary
            </Badge>
          )}
        </div>
        <p className="text-sm leading-relaxed">{explanation.summary}</p>
      </section>

      {/* Verified facts */}
      {dto.verifiedFacts.length > 0 ? (
        <section className="space-y-2">
          <SectionTitle icon={CheckCircle2} className="text-emerald-400">
            Verified facts
          </SectionTitle>
          <p className="text-xs text-muted-foreground">Calculated directly from your data.</p>
          <ul className="space-y-1.5 text-sm">
            {dto.verifiedFacts.map((f) => (
              <li key={f} className="flex gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{f}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Possible explanations — clearly hypotheses */}
      <section className="space-y-2 rounded-lg border border-dashed border-border p-4">
        <SectionTitle icon={CircleHelp}>Possible explanations</SectionTitle>
        <p className="text-xs text-muted-foreground">Not verified: these fit the facts but the data can&apos;t confirm them.</p>
        {explanation.possibleReasons.length === 0 ? (
          <p className="text-sm text-muted-foreground">There isn&apos;t enough evidence to suggest a likely cause.</p>
        ) : (
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {explanation.possibleReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </section>

      {/* Recommendations */}
      {explanation.recommendations.length > 0 ? (
        <section className="space-y-2">
          <SectionTitle icon={ListChecks}>Recommended actions</SectionTitle>
          <ol className="space-y-2">
            {explanation.recommendations.map((r, i) => (
              <li key={r} className="flex gap-3 text-sm">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">{i + 1}</span>
                <span>{r}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* Evidence gaps */}
      {dto.evidenceGaps.length > 0 ? (
        <section className="space-y-2 rounded-lg bg-muted/40 p-4">
          <SectionTitle icon={Info} className="text-muted-foreground">
            What the data can&apos;t tell us
          </SectionTitle>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {dto.evidenceGaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Calculation */}
      {dto.calculation.formula ? (
        <section className="space-y-2">
          <SectionTitle icon={Calculator}>How it&apos;s calculated</SectionTitle>
          <p className="text-sm text-muted-foreground">{dto.calculation.formula}</p>
          {dto.calculation.steps.length > 0 ? (
            <dl className="divide-y divide-border rounded-md border border-border text-sm">
              {dto.calculation.steps.map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-4 px-3 py-1.5">
                  <dt className="text-muted-foreground">{s.label}</dt>
                  <dd className="font-medium tabular-nums">{formatCell(s.value, s.format)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </section>
      ) : null}

      {/* Supporting data */}
      {dto.tables.length > 0 ? (
        <section className="space-y-4">
          <h3 className="text-sm font-semibold">Supporting data</h3>
          {dto.tables.map((t) => (
            <SupportingTable key={t.id} table={t} />
          ))}
        </section>
      ) : null}

      <div className="space-y-3 border-t border-border pt-4">
        {dto.links.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {dto.links.map((l) => (
              <Button key={l.href} asChild variant="outline" size="sm">
                <Link href={l.href}>
                  {l.label}
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </Link>
              </Button>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Sources: {dto.dataSources.join("; ")}. Data as of {new Date(dto.dataAsOf).toLocaleString("en-IN")}. Read-only — nothing is changed in your sheets.
        </p>
      </div>
    </div>
  );
}

const KPI_TITLES: Record<KpiKey, string> = {
  "total-sales": "Total sales",
  "sales-growth": "Sales growth",
  "month-to-date": "Sales growth (same dates)",
  orders: "Orders",
  "active-distributors": "Active distributors",
  products: "Products",
  "overdue-bills": "Overdue bills",
};

/**
 * Side drawer explaining one dashboard KPI. The explanation is fetched only
 * while the drawer is open for that KPI (see useKpiExplanation).
 */
export function KpiExplanationDrawer({ kpi, onClose }: { kpi: KpiKey | null; onClose: () => void }) {
  const query = useKpiExplanation(kpi);
  const dto = query.data;

  return (
    <Dialog open={kpi !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="left-auto right-0 top-0 h-full max-h-screen w-full max-w-2xl translate-x-0 translate-y-0 content-start gap-6 rounded-none border-y-0 border-r-0 sm:rounded-none">
        <DialogHeader className="pr-8">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Why this number?</p>
          <DialogTitle>{kpi ? KPI_TITLES[kpi] : ""}</DialogTitle>
          <DialogDescription>{dto?.comparisonLabel ?? "Explanation based on your own sales and payment data."}</DialogDescription>
        </DialogHeader>

        {query.isLoading ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Analysing the data behind this KPI…</p>
            <div className="grid grid-cols-3 gap-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : query.isError ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {query.error instanceof ApiError ? query.error.message : "Couldn't load the explanation."}
            </p>
            <Button variant="outline" size="sm" onClick={() => query.refetch()}>
              Try again
            </Button>
          </div>
        ) : dto ? (
          <ExplanationBody dto={dto} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
