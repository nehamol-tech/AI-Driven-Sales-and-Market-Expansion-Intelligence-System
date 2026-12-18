import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import type { NextFunction, Request, Response } from "express";
import { asyncHandler } from "../../lib/async-handler.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { kpiExplanationParamsSchema, salesTrendQuerySchema } from "./dashboard.schema.js";
import * as dashboardController from "./dashboard.controller.js";

/** KPI explanations built from receivables (the FMS Account_Process sheet) — ADMIN/MANAGER only. */
export const RECEIVABLES_KPIS: ReadonlySet<string> = new Set(["overdue-bills"]);

/** 403 for SALES_USER on receivables KPIs, before validation and before any sheet read; other KPIs keep their access. */
export function requireManagerForReceivablesKpi(req: Request, res: Response, next: NextFunction): void {
  if (!RECEIVABLES_KPIS.has(String(req.params.kpi))) {
    next();
    return;
  }
  requireRole("MANAGER")(req, res, next);
}

const router = Router();

router.use(requireAuth);

router.get("/overview", asyncHandler(dashboardController.overview));

router.get("/insights", asyncHandler(dashboardController.insights));

router.get("/sales-trend", validate({ query: salesTrendQuerySchema }), asyncHandler(dashboardController.salesTrend));

router.get("/sync-status", asyncHandler(dashboardController.syncStatus));

router.get("/sales-growth/comparable", asyncHandler(dashboardController.comparableSalesGrowth));

router.get("/kpi-explanations/:kpi", requireManagerForReceivablesKpi, validate({ params: kpiExplanationParamsSchema }), asyncHandler(dashboardController.kpiExplanation));

export default router;
