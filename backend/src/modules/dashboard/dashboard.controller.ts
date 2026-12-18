import type { Request, Response } from "express";
import type { FmsSyncStatusDTO } from "@ai-sales/shared";
import { prisma } from "../../lib/prisma.js";
import { UnauthorizedError } from "../../lib/errors.js";
import { createAIProvider } from "../../lib/ai/ai-provider.factory.js";
import { getDashboardOverview } from "./dashboard.service.js";
import { getDashboardInsights } from "./dashboard-insights.service.js";
import { getSalesTrend } from "./sales-trend.service.js";
import { getKpiExplanation, KpiUpstreamError, type LoadSheetResult } from "./kpi-explanation.service.js";
import { getComparablePeriodAnalysis } from "./sales-comparison.service.js";
import { dataFreshnessForRole } from "./month-to-date.js";
import { getCachedFmsClient } from "../fms/fms-client.factory.js";
import { getFmsSyncStatus } from "../fms/fms-auto-sync.js";
import { FMS_LAYOUT_PUBLIC, FMS_SYNC_FAILED_PUBLIC, FMS_UNAVAILABLE_PUBLIC, logUpstreamFailure } from "../../lib/public-errors.js";
import { HISTORY_FETCH_LIMIT, HISTORY_SHEET_NAME } from "../fms/fms-order-history-sync.service.js";
import { loadOverdue } from "../opportunities/overdue.service.js";
import type { KpiExplanationParams, SalesTrendQuery } from "./dashboard.schema.js";

export async function overview(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  const dashboard = await getDashboardOverview(prisma, req.user.companyId, { syncStatus: getFmsSyncStatus() });
  res.status(200).json({ ...dashboard, dataFreshness: dataFreshnessForRole(dashboard.dataFreshness, req.user.role) });
}

/**
 * GET /api/dashboard/insights — composes real, already-computed output from
 * Opportunities/Market Expansion/Distributor Expansion/Advertising
 * Analytics/Revenue Analytics into the redesigned dashboard's "Problems to
 * Fix" / "Growth Opportunities" panels. Open to every authenticated role
 * (read-only, same risk profile as the existing /overview endpoint) — no
 * `force` param, since this endpoint never itself decides to bypass a cache;
 * each underlying source's own daily cache/AI pipeline governs that.
 */
export async function insights(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  const aiProvider = createAIProvider();
  const dto = await getDashboardInsights(prisma, aiProvider, req.user.companyId);
  res.status(200).json(dto);
}

/**
 * GET /api/dashboard/sales-trend — real, live (uncached) filtered Sales
 * Trend + Top Products + Distributor Performance from the SAME filtered
 * order set. Open to every authenticated role (read-only).
 */
export async function salesTrend(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  const query = req.query as unknown as SalesTrendQuery;
  const dto = await getSalesTrend(prisma, req.user.companyId, {
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    stateId: query.stateId,
    productId: query.productId,
    distributorId: query.distributorId,
  });
  res.status(200).json(dto);
}

/**
 * GET /api/dashboard/kpi-explanations/:kpi — explains one dashboard KPI card
 * (verified facts, supporting data, AI or rule-based narrative). Called only
 * when a card is clicked; open to every authenticated role (read-only). FMS
 * failures use the same 502 convention as the Overdue endpoints.
 */
export async function kpiExplanation(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  const { kpi } = req.params as unknown as KpiExplanationParams;
  const companyId = req.user.companyId;
  const client = getCachedFmsClient();
  try {
    const dto = await getKpiExplanation(prisma, createAIProvider(), {
      companyId,
      kpi,
      // Defence in depth behind the route guard: only ADMIN/MANAGER ever get a receivables loader.
      loadOverdue: client && (req.user.role === "ADMIN" || req.user.role === "MANAGER") ? () => loadOverdue(prisma, client, companyId, new Date()) : null,
      loadSheet: sheetLoader(),
    });
    res.status(200).json(dto);
  } catch (err) {
    if (err instanceof KpiUpstreamError) {
      // The upstream detail (error text or the sheet's column problems) stays in the server log.
      logUpstreamFailure("FMS read failed (KPI explanation)", err.details, { kpi });
      const layout = typeof err.details === "object" && err.details !== null && "problems" in err.details;
      res.status(502).json({ error: { message: layout ? FMS_LAYOUT_PUBLIC : FMS_UNAVAILABLE_PUBLIC } });
      return;
    }
    throw err;
  }
}

/** Read-only, cached read of the FMS "FMS Response" sheet for the sheet-vs-dashboard checks; null when FMS isn't configured. */
function sheetLoader(): (() => Promise<LoadSheetResult>) | null {
  const client = getCachedFmsClient();
  if (!client) return null;
  return async () => {
    const result = await client.fetchData({ sheet: HISTORY_SHEET_NAME, limit: HISTORY_FETCH_LIMIT });
    if (result.status !== "ok") {
      logUpstreamFailure("FMS sheet read failed (dashboard cross-check)", "error" in result ? result.error : result.message, { sheet: HISTORY_SHEET_NAME });
      return { status: "error", message: FMS_UNAVAILABLE_PUBLIC };
    }
    return { status: "ok", rows: result.body.data, fetchedAt: result.fetchedAt ?? new Date().toISOString() };
  };
}

/**
 * GET /api/dashboard/sales-growth/comparable — this month so far vs the same
 * days of last month, in detail (sales-comparison.service.ts). Read-only;
 * an unreadable FMS sheet becomes a warning, not an error.
 */
export async function comparableSalesGrowth(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  const dto = await getComparablePeriodAnalysis(prisma, {
    companyId: req.user.companyId,
    syncStatus: getFmsSyncStatus(),
    loadSheet: sheetLoader(),
  });
  res.status(200).json({ ...dto, dataFreshness: dataFreshnessForRole(dto.dataFreshness, req.user.role) });
}

/** Tiny, uncached: every page polls it and refreshes its data when `lastImport.at` moves. */
export function toSyncStatusDTO(s: ReturnType<typeof getFmsSyncStatus>): FmsSyncStatusDTO {
  return {
    lastSuccessAt: s.lastSuccessAt ? s.lastSuccessAt.toISOString() : null,
    // Fixed text only; the upstream detail is in the server log and GET /api/fms/sync-diagnostics (ADMIN).
    syncError: s.lastFailure ? { at: s.lastFailure.at.toISOString(), message: FMS_SYNC_FAILED_PUBLIC } : null,
    lastImport: s.lastDataChange ? { ...s.lastDataChange, at: s.lastDataChange.at.toISOString() } : null,
    lastRun: s.lastRun,
  };
}

export async function syncStatus(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw new UnauthorizedError("Authentication required");
  }
  res.status(200).json(toSyncStatusDTO(getFmsSyncStatus()));
}
