"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBiEvidence } from "@/hooks/use-bi-assistant";
import { formatValue } from "./format";

const PAGE_SIZE = 25;

/** Paged evidence: the exact bills (or sheet rows) behind the answer's figures, loaded from the server page by page. */
export function EvidenceTable({ messageId, onOpenBill }: { messageId: string; onOpenBill: (billNo: string) => void }) {
  const [page, setPage] = React.useState(1);
  const { data, isLoading, isFetching, error } = useBiEvidence(messageId, page, PAGE_SIZE, true);
  if (isLoading) return <p className="py-3 text-sm text-muted-foreground">Loading evidence…</p>;
  if (error) return <p className="py-3 text-sm text-destructive">{(error as Error).message}</p>;
  if (!data) return null;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              {data.columns.map((c) => (
                <th key={c.key} className={`px-3 py-2 font-medium ${c.unit === "INR" || c.unit === "count" ? "text-right" : "text-left"}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={isFetching ? "opacity-60" : ""}>
            {data.rows.map((row, i) => (
              <tr key={i} className="border-t border-border">
                {data.columns.map((c) => {
                  const v = row[c.key];
                  if (c.key === "billNo" && v) {
                    return (
                      <td key={c.key} className="px-3 py-1.5">
                        <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => onOpenBill(String(v))}>
                          {String(v)}
                        </button>
                      </td>
                    );
                  }
                  return (
                    <td key={c.key} className={`px-3 py-1.5 ${c.unit === "INR" || c.unit === "count" ? "text-right tabular-nums" : ""} ${c.key === "recordId" ? "font-mono text-[11px] text-muted-foreground" : ""}`}>
                      {formatValue(v, c.unit)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Rows {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total.toLocaleString("en-IN")}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span>
            Page {data.page} of {pages}
          </span>
          <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
