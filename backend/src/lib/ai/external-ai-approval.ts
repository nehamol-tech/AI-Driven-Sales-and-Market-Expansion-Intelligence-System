import { env } from "../../config/env.js";
import { AIUnavailableError } from "./providers/unavailable.provider.js";

/** User-facing; names no environment variables. */
export const EXTERNAL_AI_NOT_APPROVED_REASON =
  "external AI is disabled: sending business data to an external AI provider has not been approved";

/**
 * Last line of defence, called by every external provider immediately before
 * a network request: without EXTERNAL_AI_DATA_APPROVED=true no prompt (which
 * can contain customer names and sales figures) ever leaves the server, even
 * if a provider object were created outside createAIProvider().
 */
export function assertExternalAIApproved(): void {
  if (env.EXTERNAL_AI_DATA_APPROVED !== true) throw new AIUnavailableError(EXTERNAL_AI_NOT_APPROVED_REASON);
}
