import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FmsOrderHistorySyncResult } from "../../src/modules/fms/fms-order-history-sync.service.js";

/* Sync-state persistence: every run's outcome is recorded (success even with no
 * changes, data change, failure — times only, never the error text) and restored
 * after a restart. */

const syncFmsOrderHistory = vi.fn();
vi.mock("../../src/modules/fms/fms-order-history-sync.service.js", () => ({
  HISTORY_SHEET_NAME: "FMS Response",
  HISTORY_FETCH_LIMIT: 10000,
  syncFmsOrderHistory: (...args: unknown[]) => syncFmsOrderHistory(...args),
  syncChangedData: (r: FmsOrderHistorySyncResult) => !r.dryRun && r.rowsSynced + r.rowsUpdated + r.rowsRenumbered + r.rowsMarkedCancelled + r.rowsSuperseded > 0,
}));
vi.mock("../../src/modules/audit/audit.service.js", () => ({ logAudit: vi.fn(async () => {}) }));
vi.mock("../../src/modules/opportunities/opportunities.service.js", () => ({ clearOpportunitiesCache: () => {} }));

const sync = await import("../../src/modules/fms/fms-auto-sync.js");
const { classifySync, mergeSyncState } = await import("../../src/modules/bi-assistant/sync-state.js");

const lock = () => ({ tryAcquire: vi.fn(async () => true), release: vi.fn(async () => {}) });
const result = (o: Partial<FmsOrderHistorySyncResult> = {}) =>
  ({
    dryRun: false, rowsFetched: 3, rowsSynced: 0, rowsUpdated: 0, rowsRestored: 0, rowsRenumbered: 0, rowsSuperseded: 0, rowsReconciledToExisting: 0,
    rowsSkippedDuplicate: 3, rowsFailed: 0, rowsMarkedCancelled: 0, rowsAlreadyCancelled: 0, rowsCancelledNotImported: 0, rowsMissingFromSheet: 0,
    customerNameMissing: [], errors: [], accountsCreated: 0, accountsResolved: 0,
    changes: { inserted: [], updated: [], renumbered: [], cancelled: [], superseded: [], missingFromSheet: [] }, durationMs: 1, ...o,
  }) as FmsOrderHistorySyncResult;

/** In-memory stand-in for the FmsSyncState table. */
function store() {
  const rows = new Map<string, Record<string, unknown>>();
  const upsert = vi.fn(async ({ where, create, update }: { where: { companyId: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
    rows.set(where.companyId, rows.has(where.companyId) ? { ...rows.get(where.companyId), ...update } : { lastSuccessAt: null, lastDataChangeAt: null, lastFailureAt: null, ...create });
  });
  const findUnique = vi.fn(async ({ where }: { where: { companyId: string } }) => rows.get(where.companyId) ?? null);
  return { rows, prisma: { fmsSyncState: { upsert, findUnique } } };
}

beforeEach(() => {
  syncFmsOrderHistory.mockReset();
  sync.resetFmsSyncStatus();
});

describe("persisted FMS sync state", () => {
  it("a successful run that changed nothing still records the success time (but not a data change)", async () => {
    const s = store();
    syncFmsOrderHistory.mockResolvedValue(result());
    await sync.runFmsHistorySyncExclusive({ fetchData: vi.fn() }, "co", { prisma: s.prisma as never, lock: lock() });
    const row = s.rows.get("co")!;
    expect(row.lastSuccessAt).toBeInstanceOf(Date);
    expect(row.lastDataChangeAt).toBeNull();
    expect(row.lastFailureAt).toBeNull();
  });

  it("a run that changed data records both times", async () => {
    const s = store();
    syncFmsOrderHistory.mockResolvedValue(result({ rowsSynced: 2 }));
    await sync.runFmsHistorySyncExclusive({ fetchData: vi.fn() }, "co", { prisma: s.prisma as never, lock: lock() });
    const row = s.rows.get("co")!;
    expect(row.lastDataChangeAt).toEqual(row.lastSuccessAt);
  });

  it("a failure after a success keeps the success time, records the failure time — and never the error text", async () => {
    const s = store();
    syncFmsOrderHistory.mockResolvedValueOnce(result());
    await sync.runFmsHistorySyncExclusive({ fetchData: vi.fn() }, "co", { prisma: s.prisma as never, lock: lock() });
    const success = s.rows.get("co")!.lastSuccessAt;
    syncFmsOrderHistory.mockRejectedValueOnce(new Error("connect ECONNREFUSED https://script.example/secret-id"));
    await expect(sync.runFmsHistorySyncExclusive({ fetchData: vi.fn() }, "co", { prisma: s.prisma as never, lock: lock() })).rejects.toThrow();
    const row = s.rows.get("co")!;
    expect(row.lastSuccessAt).toEqual(success);
    expect(row.lastFailureAt).toBeInstanceOf(Date);
    expect(JSON.stringify(row)).not.toContain("secret-id");
    expect(JSON.stringify(s.prisma.fmsSyncState.upsert.mock.calls)).not.toContain("ECONNREFUSED");
  });

  it("a failure to record the state never breaks the sync", async () => {
    syncFmsOrderHistory.mockResolvedValue(result());
    const broken = { fmsSyncState: { upsert: vi.fn(async () => { throw new Error("db down"); }) } };
    await expect(sync.runFmsHistorySyncExclusive({ fetchData: vi.fn() }, "co", { prisma: broken as never, lock: lock() })).resolves.toBeDefined();
    expect(sync.getFmsSyncStatus().lastSuccessAt).toBeInstanceOf(Date);
  });

  it("restart recovery: the persisted success and failure come back; the error text does not", async () => {
    const success = new Date("2026-12-17T09:00:00Z");
    const failure = new Date("2026-12-17T09:05:00Z");
    sync.restoreSyncStatus({ lastSuccessAt: success, lastDataChangeAt: null, lastFailureAt: failure });
    const st = sync.getFmsSyncStatus();
    expect(st.lastSuccessAt).toEqual(success);
    expect(st.lastFailure?.at).toEqual(failure);
    expect(st.lastFailure?.message).toBe(sync.RESTORED_FAILURE_MESSAGE);
  });

  it("restart recovery: a failure older than the last success is not restored as current", () => {
    sync.restoreSyncStatus({ lastSuccessAt: new Date("2026-12-17T09:10:00Z"), lastDataChangeAt: null, lastFailureAt: new Date("2026-12-17T09:05:00Z") });
    expect(sync.getFmsSyncStatus().lastFailure).toBeNull();
  });

  it("the assistant's view after a restart: persisted times, nothing invented, separate values", () => {
    const persisted = { lastSuccessAt: new Date("2026-12-17T09:00:00Z"), lastDataChangeAt: new Date("2026-12-17T08:00:00Z"), lastFailureAt: null };
    // Fresh process: nothing in memory except a data-change time rebuilt from record creation times.
    const merged = mergeSyncState({ lastSuccessAt: null, lastFailure: null }, persisted);
    expect(merged).toEqual(persisted);
    expect(mergeSyncState({ lastSuccessAt: null, lastFailure: null }, null)).toEqual({ lastSuccessAt: null, lastDataChangeAt: null, lastFailureAt: null });
    const now = new Date("2026-12-17T09:03:00Z");
    expect(classifySync({ autoSyncEnabled: true, intervalMs: 300_000, ...merged, now }).state).toBe("fresh");
    expect(classifySync({ autoSyncEnabled: true, intervalMs: 300_000, ...merged, now: new Date("2026-12-17T10:00:00Z") }).state).toBe("stale");
    expect(classifySync({ autoSyncEnabled: false, intervalMs: 300_000, ...merged, now }).message).toContain("last successful (manual) sync was 3 minutes ago");
    expect(classifySync({ autoSyncEnabled: true, intervalMs: 300_000, lastSuccessAt: null, lastFailureAt: null, now }).state).toBe("unknown");
  });
});
