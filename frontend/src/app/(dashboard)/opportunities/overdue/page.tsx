"use client";

import { OverdueAccountsPanel } from "@/components/opportunities/overdue-accounts-view";
import { ManagerOnly } from "@/components/layout/manager-only";

/** /opportunities/overdue — a static route, so it takes precedence over /opportunities/[category]. Receivables: ADMIN/MANAGER only. */
export default function OverdueAccountsPage() {
  return (
    <ManagerOnly what="Overdue accounts">
      <OverdueAccountsPanel />
    </ManagerOnly>
  );
}
