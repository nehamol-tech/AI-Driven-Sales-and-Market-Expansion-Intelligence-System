"use client";

import { useParams, useSearchParams } from "next/navigation";
import { OverdueBillDetailPanel } from "@/components/opportunities/overdue-bills-view";
import { ManagerOnly } from "@/components/layout/manager-only";

/** /opportunities/overdue/bills/<billNo>[?account=<accountId>] — one bill's details; `account` is the customer list it was opened from. Receivables: ADMIN/MANAGER only. */
export default function OverdueBillDetailPage() {
  const params = useParams<{ billNo: string }>();
  const searchParams = useSearchParams();
  const billNo = decodeURIComponent(params.billNo);
  return (
    <ManagerOnly what="Bill payment details">
      <OverdueBillDetailPanel key={billNo} billNo={billNo} fromAccountId={searchParams.get("account") ?? undefined} />
    </ManagerOnly>
  );
}
