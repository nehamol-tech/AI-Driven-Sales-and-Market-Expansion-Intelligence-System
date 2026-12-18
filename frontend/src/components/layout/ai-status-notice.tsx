import { Info, ShieldCheck } from "lucide-react";
import type { AIStatusDTO } from "@ai-sales/shared";

/**
 * Shown on every page while no AI model is connected, so nothing in the app
 * can be mistaken for an AI answer: every insight is then rule-based,
 * calculated directly from the FMS sheet and database records. When sending
 * business data to an external AI provider has not been approved, it says so
 * explicitly — no customer or sales data leaves the server.
 */
export function AIStatusNotice({ status }: { status: AIStatusDTO | undefined }) {
  if (!status || status.configured) return null;
  const externalDisabled = status.externalDataApproved !== true;
  return (
    <p className="mb-4 flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground" role="status">
      {externalDisabled ? <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
      <span>
        {externalDisabled ? (
          <>
            <span className="font-medium text-foreground">External AI is disabled</span> — no customer names, sales figures or other
            business data are sent to any AI provider.{" "}
          </>
        ) : (
          <>
            <span className="font-medium text-foreground">AI is not connected</span> ({status.reason}).{" "}
          </>
        )}
        Every insight, score and answer in the app is <span className="font-medium text-foreground">rule-based</span>: calculated
        directly from your FMS sheet and database records, and labelled &ldquo;Rule-based&rdquo;. No AI-generated text is shown.
      </span>
    </p>
  );
}
