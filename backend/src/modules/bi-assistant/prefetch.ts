/**
 * Reads the live FMS sheets an answer needs BEFORE the read-only database
 * transaction opens, so a slow sheet read can never hold (or time out) a
 * database transaction. The tools then read from this in-memory copy.
 */
import type { FetchFmsDataParams, FetchFmsDataResult, FmsClient } from "../fms/fms.client.js";

/** The exact sheet requests each tool makes now live in registry.ts (re-exported here for existing callers). */
export { SHEETS_FOR_INTENT } from "./registry.js";

const key = (p: FetchFmsDataParams) => `${p.sheet ?? ""}|${p.limit ?? ""}`;

export async function prefetchSheets(client: FmsClient | null, requests: readonly FetchFmsDataParams[]): Promise<FmsClient | null> {
  if (!client) return null;
  const results = new Map<string, FetchFmsDataResult>();
  await Promise.all(requests.map(async (r) => results.set(key(r), await client.fetchData(r))));
  return {
    async fetchData(params: FetchFmsDataParams): Promise<FetchFmsDataResult> {
      const hit = results.get(key(params));
      // A request that was not prefetched is refused rather than made inside the transaction.
      return hit ?? { status: "network_error", message: `Sheet "${params.sheet ?? ""}" was not prefetched for this answer` };
    },
  };
}
