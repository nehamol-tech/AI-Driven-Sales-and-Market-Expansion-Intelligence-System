"use client";

import * as React from "react";
import { CalendarRange, ChevronDown, ChevronRight, Database, FileSpreadsheet, Info, ListOrdered, Sigma } from "lucide-react";
import type { BiAnswerDTO } from "@ai-sales/shared";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { AnswerChart } from "./answer-chart";
import { EvidenceTable } from "./evidence-table";
import { formatIndiaDay, formatTimestamp, formatValue } from "./format";

const SYNC_LABEL: Record<BiAnswerDTO["sources"][number]["syncState"], string> = {
  fresh: "Up to date",
  stale: "Stale",
  failed: "Last sync failed",
  unknown: "Sync status unknown",
  live: "Read live",
};
const SYNC_STYLE: Record<BiAnswerDTO["sources"][number]["syncState"], string> = {
  fresh: "text-emerald-400",
  stale: "text-amber-400",
  failed: "text-destructive",
  unknown: "text-amber-400",
  live: "text-emerald-400",
};

interface Props {
  messageId: string;
  answer: BiAnswerDTO;
  onAsk: (question: string) => void;
  onOpenBill: (billNo: string) => void;
  disabled?: boolean;
}

/** One answer. Everything shown is from the server's calculation — this component formats, it never computes figures. */
export function AnswerCard({ messageId, answer, onAsk, onOpenBill, disabled }: Props) {
  const [showCalc, setShowCalc] = React.useState(false);
  const [showEvidence, setShowEvidence] = React.useState(false);

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-base font-semibold">{answer.title}</h3>
        <Badge variant="outline" title="Calculated by fixed rules from your records. No AI was used.">
          Rule-based
        </Badge>
      </div>

      {answer.summary.length > 0 && (
        <div className="space-y-1 text-sm">
          {answer.summary.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
        </div>
      )}

      {answer.dateRanges.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <CalendarRange className="h-3.5 w-3.5" aria-hidden />
          {answer.dateRanges.map((d, i) => (
            <span key={i} className="rounded border border-border px-1.5 py-0.5">
              {d.from === d.to ? formatIndiaDay(d.from) : `${formatIndiaDay(d.from)} – ${formatIndiaDay(d.to)}`}
            </span>
          ))}
          {answer.periodAssumed && <span className="text-amber-400">period assumed — see note</span>}
        </div>
      )}

      {answer.figures.length > 0 && (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {answer.figures.map((f, i) => (
            <div key={i} className="rounded-md border border-border bg-muted/20 px-3 py-2">
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd className={`mt-0.5 ${f.unit === "text" ? "text-sm" : "text-lg font-semibold tabular-nums"}`}>{formatValue(f.value, f.unit)}</dd>
            </div>
          ))}
        </dl>
      )}

      {answer.chart && answer.chart.data.length > 0 && <AnswerChart chart={answer.chart} />}

      {answer.table && answer.table.rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                {answer.table.columns.map((c) => (
                  <th key={c.key} className={`px-3 py-2 font-medium ${c.unit && c.unit !== "text" && c.unit !== "date" ? "text-right" : "text-left"}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {answer.table.rows.map((row, i) => {
                const accountId = answer.table?.rowAccountIds?.[i];
                return (
                  <tr key={i} className="border-t border-border">
                    {answer.table!.columns.map((c) => {
                      const v = row[c.key];
                      const isName = c.key === "customer" && accountId && typeof v === "string";
                      return (
                        <td key={c.key} className={`px-3 py-1.5 ${c.unit && c.unit !== "text" && c.unit !== "date" ? "text-right tabular-nums" : ""}`}>
                          {isName ? (
                            <button
                              type="button"
                              disabled={disabled}
                              className="text-left text-primary underline-offset-2 hover:underline disabled:opacity-50"
                              title="Ask about this customer"
                              onClick={() => onAsk(`Tell me about "${v}"`)}
                            >
                              {v}
                            </button>
                          ) : (
                            formatValue(v, c.unit)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {answer.notes.length > 0 && (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {answer.notes.map((n, i) => (
            <li key={i} className="flex gap-1.5">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{n}</span>
            </li>
          ))}
        </ul>
      )}

      {answer.clarification && (
        <div className="space-y-2">
          <p className="text-sm">{answer.clarification.prompt}</p>
          <div className="flex flex-wrap gap-2">
            {answer.clarification.options.map((o) => (
              <button
                key={o.question}
                type="button"
                disabled={disabled}
                onClick={() => onAsk(o.question)}
                className="rounded-full border border-border px-3 py-1 text-xs hover:bg-accent disabled:opacity-50"
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {answer.sources.length > 0 && (
        <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
          {answer.sources.map((s, i) => (
            <div key={i} className="flex gap-1.5" title={s.detail}>
              {s.kind === "sheet" ? <FileSpreadsheet className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <Database className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
              <span>
                <span className="text-foreground">Source:</span> {s.name} · {s.kind === "sheet" ? "read" : "last successful sync"} {formatTimestamp(s.syncedAt)}
                {" · "}
                <span className={SYNC_STYLE[s.syncState]}>{SYNC_LABEL[s.syncState]}</span>
                {s.syncState !== "fresh" && s.syncState !== "live" && <span className="block text-amber-400">{s.syncMessage}</span>}
              </span>
            </div>
          ))}
        </div>
      )}

      {answer.calculation.length > 0 && (
        <Section open={showCalc} onToggle={() => setShowCalc((v) => !v)} icon={<Sigma className="h-3.5 w-3.5" aria-hidden />} label="How this was calculated">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
            {answer.calculation.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ol>
        </Section>
      )}

      {answer.evidence && answer.evidence.total > 0 && (
        <Section
          open={showEvidence}
          onToggle={() => setShowEvidence((v) => !v)}
          icon={<ListOrdered className="h-3.5 w-3.5" aria-hidden />}
          label={`Evidence: ${answer.evidence.description} (${answer.evidence.total.toLocaleString("en-IN")})`}
        >
          {showEvidence && <EvidenceTable messageId={messageId} onOpenBill={onOpenBill} />}
        </Section>
      )}
    </Card>
  );
}

function Section({ open, onToggle, icon, label, children }: { open: boolean; onToggle: () => void; icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-center gap-1.5 text-xs font-medium text-foreground hover:underline">
        {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
        {icon}
        {label}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}
