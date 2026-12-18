"use client";

import { useParams } from "next/navigation";
import { OverdueCustomerBillsPanel } from "@/components/opportunities/overdue-bills-view";
import { ManagerOnly } from "@/components/layout/manager-only";

/** /opportunities/overdue/<accountId> — one overdue customer's bills. Receivables: ADMIN/MANAGER only. */
export default function OverdueCustomerBillsPage() {
  const params = useParams<{ accountId: string }>();
  const accountId = decodeURIComponent(params.accountId);
  // Keyed so another customer starts again at page 1.
  return (
    <ManagerOnly what="Overdue bills">
      <OverdueCustomerBillsPanel key={accountId} accountId={accountId} />
    </ManagerOnly>
  );
}
