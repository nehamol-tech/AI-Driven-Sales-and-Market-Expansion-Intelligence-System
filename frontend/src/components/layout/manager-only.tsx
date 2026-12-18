"use client";

import * as React from "react";
import { Lock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { usePermissions } from "@/hooks/use-permissions";

/**
 * Renders its children only for ADMIN/MANAGER. For any other role (e.g. a
 * SALES_USER opening a restricted URL directly) the children are never
 * mounted, so none of their data hooks run and no API request is made. The
 * server enforces the same rule (403) — this only avoids a broken screen.
 */
export function ManagerOnly({ children, what }: { children: React.ReactNode; what: string }) {
  const { role, isAdmin, isManager } = usePermissions();
  if (!role) return null; // still loading the signed-in user
  if (isAdmin || isManager) return <>{children}</>;
  return <ManagerOnlyNotice what={what} />;
}

export function ManagerOnlyNotice({ what }: { what: string }) {
  return (
    <Card>
      <CardContent className="flex items-start gap-3 py-6 text-sm">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div>
          <p className="font-medium">{what} is available to managers and admins only.</p>
          <p className="text-muted-foreground">Ask a manager if you need this information.</p>
        </div>
      </CardContent>
    </Card>
  );
}
