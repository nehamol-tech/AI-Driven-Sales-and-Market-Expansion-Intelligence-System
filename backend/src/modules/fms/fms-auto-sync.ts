import { PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma as defaultPrisma } from "../../lib/prisma.js";
import { logger } from "../../lib/logger.js";
import { redactSecrets } from "../../lib/public-errors.js";
import { logAudit } from "../audit/audit.service.js";
import { clearAdvertisingAnalyticsCache } from "../advertising/advertising-analytics.service.js";
import { clearDistributorExpansionCache } from "../distributors/distributor-expansion.service.js";
import { clearMarketExpansionCache } from "../market-expansion/market-expansion.service.js";
import { clearOpportunitiesCache } from "../opportunities/opportunities.service.js";
import { clearRevenueAnalyticsCache } from "../revenue-analytics/revenue-analytics.service.js";
import { missingCustomerLabel } from "./fms-order-sync.util.js";
import { clearSalesAgentCache } from "../sales-agent/sales-agent.service.js";
import { clearKpiExplanationCache } from "../dashboard/kpi-explanation.service.js";
import { clearComparablePeriodCache } from "../dashboard/sales-comparison.service.js";
import type { FmsClient } from "./fms.client.js";
import { getFmsClient } from "./fms-client.factory.js";
import { syncChangedData, syncFmsOrderHistory, type FmsOrderHistorySyncResult } from "./fms-order-history-sync.service.js";

/**
 * Automatic FMS → database sync: runs the "FMS Response" history sync
 * (fms-order-history-sync.service.ts) on a timer, so new, edited and
 * cancelled bills reach the dashboard without anyone running an import.
 * The dashboard keeps reading only the database; page loads never sync.
 *
 * Exactly one sync runs at a time — automatic or the manual
 * POST /api/fms/sync-history — within this process (a flag) and across
 * backend processes (a Postgres advisory lock). A run that can't get both is
 * skipped, never queued.
 */

/** Arbitrary, fixed advisory-lock key for "FMS history sync". */
export const FMS_SYNC_LOCK_KEY = 7_301_726_001;

export class FmsSyncInProgressError extends Error {
  constructor() {
    super("An FMS sync is already running; try again shortly.");
    this.name = "FmsSyncInProgressError";
  }
}

export interface SyncLock {
  tryAcquire(): Promise<boolean>;
  release(): Promise<void>;
}

/**
 * Session-level Postgres advisory lock on its own single-connection client,
 * so acquire and release always run on the same connection (the app's
 * pooled client can't guarantee that). If the process dies, its connection
 * closes and Postgres frees the lock.
 */
export function postgresAdvisoryLock(databaseUrl: string, key = FMS_SYNC_LOCK_KEY): SyncLock {
  let client: PrismaClient | null = null;
  const connect = () => {
    if (!client) {
      const url = new URL(databaseUrl);
      url.searchParams.set("connection_limit", "1");
      client = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    }
    return client;
  };
  return {
    async tryAcquire() {
      const rows = await connect().$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${key}::bigint) AS locked`;
      return rows[0]?.locked === true;
    },
    async release() {
      await connect().$queryRaw`SELECT pg_advisory_unlock(${key}::bigint)`;
    },
  };
}

let defaultLock: SyncLock | null = null;
const getDefaultLock = () => (defaultLock ??= postgresAdvisoryLock(env.DATABASE_URL));

/** The daily-cached report pages, recomputed from the database on their next load once a sync changed it. */
export function clearSalesDerivedCaches(): void {
  clearOpportunitiesCache();
  clearRevenueAnalyticsCache();
  clearSalesAgentCache();
  clearMarketExpansionCache();
  clearDistributorExpansionCache();
  clearAdvertisingAnalyticsCache();
  clearKpiExplanationCache();
  clearComparablePeriodCache();
}

let running = false;
let lastSyncFinishedAt: Date | null = null;
/** The most recent run's failure, cleared by the next successful run — so a broken sync is shown, not just logged. */
let lastSyncFailure: { at: Date; message: string } | null = null;
/** Sheet rows the last successful run couldn't sync (missing/invalid fields), with the sync's own reasons. */
let lastRowProblems: { count: number; messages: string[] } = { count: 0, messages: [] };
let lastRowNotices: string[] = [];
/** The latest run that changed stored sales (new, changed or cancelled bills). */
let lastDataChange: FmsDataChange | null = null;
/** What the latest successful run did, even when it changed nothing. */
let lastRun: { inserted: number; updated: number; cancelled: number } | null = null;

export interface FmsDataChange {
  at: Date;
  inserted: number;
  updated: number;
  cancelled: number;
  /** Bill Nos. newly imported by that run (first 100). */
  insertedBills: string[];
}

/** When a (non-dry-run) FMS history sync last finished successfully in this process; null if none since start. Shown as the dashboard's data freshness. */
export function getLastFmsSyncAt(): Date | null {
  return lastSyncFinishedAt;
}

export interface FmsSyncStatus {
  lastSuccessAt: Date | null;
  /** Set when the latest run failed (e.g. the Apps Script couldn't be reached); null after a success. */
  lastFailure: { at: Date; message: string } | null;
  /** Rows in the sheet the last successful run couldn't import, and why. */
  rowsNotSynced: number;
  rowProblems: string[];
  /** Rows synced with something to fix in the sheet (e.g. a blank Customer Name). */
  rowNotices: string[];
  /** The latest run that changed stored sales; the frontend refreshes every page when this moves. */
  lastDataChange: FmsDataChange | null;
  lastRun: { inserted: number; updated: number; cancelled: number } | null;
}

export function getFmsSyncStatus(): FmsSyncStatus {
  return { lastSuccessAt: lastSyncFinishedAt, lastFailure: lastSyncFailure, rowsNotSynced: lastRowProblems.count, rowProblems: lastRowProblems.messages, rowNotices: lastRowNotices, lastDataChange, lastRun };
}

/** Test-only: forget the status between test cases. */
export function resetFmsSyncStatus(): void {
  lastSyncFinishedAt = null;
  lastSyncFailure = null;
  lastRowProblems = { count: 0, messages: [] };
  lastRowNotices = [];
  lastDataChange = null;
  lastRun = null;
}

export interface ExclusiveSyncOptions {
  prisma?: PrismaClient;
  lock?: SyncLock;
  dryRun?: boolean;
  /** Fold negative adjustment rows into their bill (default: FMS_NEGATIVE_ADJUSTMENTS_ENABLED). */
  applyAdjustments?: boolean;
}

/**
 * Runs the history sync with the one-at-a-time guarantee, and clears the
 * report caches when it changed data. Throws FmsSyncInProgressError when
 * another run holds the flag or the lock. A dry run writes nothing and takes
 * no lock.
 */
export async function runFmsHistorySyncExclusive(
  client: FmsClient,
  companyId: string,
  options: ExclusiveSyncOptions = {},
): Promise<FmsOrderHistorySyncResult> {
  const prisma = options.prisma ?? defaultPrisma;
  const applyAdjustments = options.applyAdjustments ?? env.FMS_NEGATIVE_ADJUSTMENTS_ENABLED;
  if (options.dryRun) return syncFmsOrderHistory(prisma, client, companyId, { dryRun: true, applyAdjustments });

  if (running) throw new FmsSyncInProgressError();
  running = true;
  const lock = options.lock ?? getDefaultLock();
  let acquired = false;
  try {
    acquired = await lock.tryAcquire();
    if (!acquired) throw new FmsSyncInProgressError();
    let result: FmsOrderHistorySyncResult;
    try {
      result = await syncFmsOrderHistory(prisma, client, companyId, { applyAdjustments });
    } catch (err) {
      // Kept in memory (redacted) for the ADMIN-only diagnostics endpoint and the log; public responses show FMS_SYNC_FAILED_PUBLIC.
      lastSyncFailure = { at: new Date(), message: redactSecrets(err instanceof Error ? err.message : String(err)) };
      await persistSyncState(prisma, companyId, { lastFailureAt: lastSyncFailure.at });
      throw err;
    }
    if (syncChangedData(result)) clearSalesDerivedCaches();
    lastSyncFinishedAt = new Date();
    await persistSyncState(prisma, companyId, { lastSuccessAt: lastSyncFinishedAt, ...(syncChangedData(result) ? { lastDataChangeAt: lastSyncFinishedAt } : {}) });
    lastSyncFailure = null;
    lastRowProblems = { count: result.rowsFailed, messages: result.errors.slice(0, 20) };
    const run = { inserted: result.rowsSynced, updated: result.rowsUpdated + result.rowsRenumbered, cancelled: result.rowsMarkedCancelled + result.rowsSuperseded };
    lastRun = run;
    if (syncChangedData(result)) lastDataChange = { at: lastSyncFinishedAt, ...run, insertedBills: result.changes.inserted.slice(0, 100) };
    lastRowNotices = (result.customerNameMissing ?? []).slice(0, 20).map((b) => `Bill No. ${b}: Customer Name is blank in the FMS sheet — counted as "${missingCustomerLabel(b)}" until it's filled in`);
    return result;
  } finally {
    if (acquired) await lock.release().catch((err) => logger.error("Failed to release the FMS sync lock", { error: String(err) }));
    running = false;
  }
}

export interface PersistedSyncState {
  lastSuccessAt: Date | null;
  lastDataChangeAt: Date | null;
  lastFailureAt: Date | null;
}

/**
 * Records a run's outcome so it survives a restart. Only timestamps are stored —
 * never the error text. A failure to record is logged and never breaks the sync.
 */
export async function persistSyncState(
  prisma: Pick<PrismaClient, "fmsSyncState">,
  companyId: string,
  data: Partial<PersistedSyncState>,
): Promise<void> {
  try {
    await prisma.fmsSyncState.upsert({ where: { companyId }, create: { companyId, ...data }, update: data });
  } catch (err) {
    logger.warn("Could not record the FMS sync state", { error: err instanceof Error ? err.message : String(err) });
  }
}

export async function loadPersistedSyncState(prisma: Pick<PrismaClient, "fmsSyncState">, companyId: string): Promise<PersistedSyncState | null> {
  const row = await prisma.fmsSyncState.findUnique({ where: { companyId }, select: { lastSuccessAt: true, lastDataChangeAt: true, lastFailureAt: true } });
  return row ?? null;
}

/** Message shown for a failure recorded before a restart: its details exist only in the server log of that time. */
export const RESTORED_FAILURE_MESSAGE = "The last FMS sync attempt before the server restarted failed; the details are in the server log.";

/** After a restart, restores the last success / failure times into memory (only when memory has none). */
export function restoreSyncStatus(state: PersistedSyncState | null): void {
  if (!state) return;
  if (!lastSyncFinishedAt && state.lastSuccessAt) lastSyncFinishedAt = state.lastSuccessAt;
  if (!lastSyncFailure && state.lastFailureAt && (!state.lastSuccessAt || state.lastFailureAt > state.lastSuccessAt)) {
    lastSyncFailure = { at: state.lastFailureAt, message: RESTORED_FAILURE_MESSAGE };
  }
}

/** FMS_AUTO_SYNC_COMPANY_ID if it exists, otherwise the only company; null when ambiguous or missing. */
export async function resolveAutoSyncCompanyId(
  prisma: Pick<PrismaClient, "company">,
  configured: string | undefined,
): Promise<string | null> {
  if (configured) {
    const company = await prisma.company.findUnique({ where: { id: configured }, select: { id: true } });
    return company?.id ?? null;
  }
  const companies = await prisma.company.findMany({ select: { id: true }, take: 2 });
  return companies.length === 1 ? companies[0].id : null;
}

/** One automatic run: skipped if another is in progress; never throws. */
export async function runAutoSyncOnce(client: FmsClient, companyId: string, options: ExclusiveSyncOptions = {}): Promise<void> {
  try {
    const result = await runFmsHistorySyncExclusive(client, companyId, options);
    const summary = {
      inserted: result.rowsSynced,
      updated: result.rowsUpdated,
      restored: result.rowsRestored,
      renumbered: result.rowsRenumbered,
      cancelled: result.rowsMarkedCancelled,
      superseded: result.rowsSuperseded,
      adjustmentRows: result.rowsAdjustment,
      adjustmentsUnapplied: result.rowsAdjustmentUnapplied,
      unchanged: result.rowsSkippedDuplicate,
      failed: result.rowsFailed,
      missingFromSheet: result.rowsMissingFromSheet,
      durationMs: result.durationMs,
    };
    logger.info("FMS automatic sync finished", summary);
    // Full row messages for diagnostics (SALES_USER sees only counts on the dashboard).
    if (result.errors.length > 0) logger.warn("FMS rows not synced", { rows: result.errors.slice(0, 50).map(redactSecrets) });
    if (syncChangedData(result)) {
      await logAudit({
        userId: null,
        action: "FMS_ORDER_HISTORY_AUTO_SYNCED",
        entityType: "SalesRecord",
        entityId: null,
        metadata: { ...summary, accountsCreated: result.accountsCreated, changes: result.changes, errors: result.errors },
      });
    }
  } catch (err) {
    if (err instanceof FmsSyncInProgressError) {
      logger.info("FMS automatic sync skipped: another sync is in progress");
      return;
    }
    logger.error("FMS automatic sync failed; will retry next interval", { error: redactSecrets(err instanceof Error ? err.message : String(err)) });
  }
}

/**
 * Calls `run` after `initialDelayMs`, then `intervalMs` after each run
 * finishes — so runs never pile up. Timers don't keep the process alive.
 */
export function startFmsAutoSync(options: { intervalMs: number; initialDelayMs: number; run: () => Promise<void> }): { stop: () => void } {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(async () => {
      await options.run();
      schedule(options.intervalMs);
    }, delay);
    timer.unref();
  };
  schedule(options.initialDelayMs);
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

/** Starts the automatic sync if FMS_AUTO_SYNC_ENABLED and an FMS URL are configured (called from server.ts). */
/** Bills a single sync run inserts are created within seconds of each other; this window groups them. */
const IMPORT_BATCH_WINDOW_MS = 5 * 60_000;

/**
 * The most recent batch of FMS bills in the database (records created within
 * IMPORT_BATCH_WINDOW_MS of the newest one), so the dashboard can still say
 * what the last import brought in after a server restart. Only new bills can
 * be recovered this way; updates and cancellations aren't timestamped apart.
 */
export async function loadLastImportFromDatabase(
  prisma: Pick<PrismaClient, "salesRecord">,
  companyId: string,
): Promise<FmsDataChange | null> {
  const newest = await prisma.salesRecord.aggregate({ where: { companyId, source: "FMS_SYNC" }, _max: { createdAt: true } });
  const at = newest._max.createdAt;
  if (!at) return null;
  const batch = await prisma.salesRecord.findMany({
    where: { companyId, source: "FMS_SYNC", createdAt: { gt: new Date(at.getTime() - IMPORT_BATCH_WINDOW_MS) } },
    select: { externalRef: true },
    orderBy: { createdAt: "asc" },
  });
  return { at, inserted: batch.length, updated: 0, cancelled: 0, insertedBills: batch.slice(0, 100).map((r) => (r.externalRef ?? "").split("|")[0]) };
}

export async function startConfiguredFmsAutoSync(): Promise<void> {
  if (!env.FMS_AUTO_SYNC_ENABLED) return;
  const client = getFmsClient();
  if (!client) {
    logger.warn("FMS automatic sync is enabled but no FMS URL is configured; not starting");
    return;
  }
  const companyId = await resolveAutoSyncCompanyId(defaultPrisma, env.FMS_AUTO_SYNC_COMPANY_ID);
  if (!companyId) {
    logger.warn("FMS automatic sync is enabled but its company is unknown (set FMS_AUTO_SYNC_COMPANY_ID); not starting");
    return;
  }
  restoreSyncStatus(
    await loadPersistedSyncState(defaultPrisma, companyId).catch((err) => {
      logger.warn("Could not read the persisted FMS sync state", { error: String(err) });
      return null;
    }),
  );
  if (!lastDataChange) {
    lastDataChange = await loadLastImportFromDatabase(defaultPrisma, companyId).catch((err) => {
      logger.warn("Could not read the last FMS import from the database", { error: String(err) });
      return null;
    });
  }
  const intervalMs = env.FMS_AUTO_SYNC_INTERVAL_MINUTES * 60_000;
  startFmsAutoSync({ intervalMs, initialDelayMs: 60_000, run: () => runAutoSyncOnce(client, companyId) });
  logger.info("FMS automatic sync started", { intervalMinutes: env.FMS_AUTO_SYNC_INTERVAL_MINUTES });
}
