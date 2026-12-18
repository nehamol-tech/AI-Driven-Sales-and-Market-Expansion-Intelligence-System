"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { useBiBill } from "@/hooks/use-bi-assistant";
import { formatIndiaDay, formatTimestamp, formatValue } from "./format";

/** The stored rows behind one Bill No. — including cancelled / superseded versions, clearly marked. */
export function BillDetailDialog({ billNo, onClose }: { billNo: string | null; onClose: () => void }) {
  const { data, isLoading, error } = useBiBill(billNo);
  return (
    <Dialog open={!!billNo} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bill {billNo}</DialogTitle>
          <DialogDescription>
            {data ? `${data.source.name} · synced ${formatTimestamp(data.source.syncedAt)}` : "Stored sales records for this Bill No."}
          </DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
        {data?.records.map((r) => (
          <div key={r.id} className="space-y-2 rounded-md border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.customerName || "(blank in sheet)"}</span>
              {r.cancelled ? <Badge variant="warning">Cancelled / superseded — not counted</Badge> : <Badge variant="success">Counted in sales</Badge>}
            </div>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              <Row label="Sale date (dispatched)" value={formatIndiaDay(r.date)} />
              <Row label="Bill amount" value={formatValue(r.orderValue, "INR")} />
              <Row label="Order taken by" value={r.orderTaken ?? "—"} />
              <Row label="Dispatched by" value={r.dispatchedBy ?? "—"} />
              <Row label="Dispatched date" value={r.dispatchedDate ? formatIndiaDay(r.dispatchedDate.slice(0, 10)) : "—"} />
              <Row label="Sheet timestamp" value={r.sheetTimestamp ?? "—"} />
            </dl>
            {r.productAndQty && (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Products &amp; qty (as typed in the sheet): </span>
                {r.productAndQty}
              </p>
            )}
            <p className="font-mono text-[11px] text-muted-foreground">Record ID {r.id}</p>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 sm:block">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
