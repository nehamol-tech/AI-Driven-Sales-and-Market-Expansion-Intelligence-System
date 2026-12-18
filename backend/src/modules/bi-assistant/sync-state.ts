/**
 * Classifies how current the synced sales data is. Pure, unit-tested.
 * "fresh"   — the last automatic FMS sync succeeded recently;
 * "stale"   — the last success is older than three sync intervals;
 * "failed"  — the latest attempt failed (figures are from the last success);
 * "unknown" — no sync has finished since the server started, or automatic sync is off.
 * Live-sheet sources are "live" and carry the time the sheet was actually read.
 * The FMS error text itself is never shown (it can contain connection details).
 */
import type { BiSyncState } from "@ai-sales/shared";

export interface SyncInput {
  autoSyncEnabled: boolean;
  intervalMs: number;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  now: Date;
}

function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "less than a minute ago";
  if (min < 90) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function classifySync(s: SyncInput): { state: BiSyncState; message: string } {
  const every = `every ${Math.round(s.intervalMs / 60_000)} minutes`;
  if (!s.autoSyncEnabled) {
    return {
      state: "unknown",
      message: s.lastSuccessAt
        ? `Automatic FMS sync is turned off on this server. The last successful (manual) sync was ${ago(s.now.getTime() - s.lastSuccessAt.getTime())}.`
        : "Automatic FMS sync is turned off on this server and no successful sync has been recorded.",
    };
  }
  if (s.lastFailureAt && (!s.lastSuccessAt || s.lastFailureAt > s.lastSuccessAt)) {
    return {
      state: "failed",
      message: s.lastSuccessAt
        ? `The latest FMS sync attempt failed (${ago(s.now.getTime() - s.lastFailureAt.getTime())}). Figures are from the last successful sync, ${ago(s.now.getTime() - s.lastSuccessAt.getTime())}.`
        : `The latest FMS sync attempt failed (${ago(s.now.getTime() - s.lastFailureAt.getTime())}) and no sync has succeeded since the server started. Figures are from data stored earlier.`,
    };
  }
  if (!s.lastSuccessAt) {
    return { state: "unknown", message: `No FMS sync has finished since the server started (it runs about a minute after start-up, then ${every}). Figures are from data stored earlier.` };
  }
  const age = s.now.getTime() - s.lastSuccessAt.getTime();
  if (age > 3 * s.intervalMs + 60_000) {
    return { state: "stale", message: `The last successful FMS sync was ${ago(age)} — longer than expected (it should run ${every}). Recent sheet changes may be missing.` };
  }
  return { state: "fresh", message: `Synced from the FMS sheet ${ago(age)} (automatic, ${every}).` };
}

export interface SyncTimes {
  lastSuccessAt: Date | null;
  lastDataChangeAt: Date | null;
  lastFailureAt: Date | null;
}

/**
 * Combines this process's in-memory status with the persisted row (which survives
 * restarts): the later of the two for success and failure; the persisted value for the
 * last data change. Nothing is derived from record timestamps.
 */
export function mergeSyncState(
  memory: { lastSuccessAt: Date | null; lastFailure: { at: Date } | null },
  persisted: SyncTimes | null,
): SyncTimes {
  const later = (a: Date | null | undefined, b: Date | null | undefined) => (!a ? (b ?? null) : !b ? a : a > b ? a : b);
  return {
    lastSuccessAt: later(memory.lastSuccessAt, persisted?.lastSuccessAt),
    // Persisted value only: after a restart the in-memory "last data change" is rebuilt from bill creation
    // times (dashboard behaviour), which is a record timestamp, not a recorded sync.
    lastDataChangeAt: persisted?.lastDataChangeAt ?? null,
    lastFailureAt: later(memory.lastFailure?.at, persisted?.lastFailureAt),
  };
}
