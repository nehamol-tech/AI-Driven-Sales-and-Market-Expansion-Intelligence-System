import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { validate } from "../../middleware/validate.middleware.js";
import { kpiExplanationParamsSchema, salesTrendQuerySchema } from "./dashboard.schema.js";
import * as dashboardController from "./dashboard.controller.js";

const router = Router();

router.use(requireAuth);

router.get("/overview", asyncHandler(dashboardController.overview));

router.get("/insights", asyncHandler(dashboardController.insights));

router.get("/sales-trend", validate({ query: salesTrendQuerySchema }), asyncHandler(dashboardController.salesTrend));

router.get("/sync-status", asyncHandler(dashboardController.syncStatus));

router.get("/sales-growth/comparable", asyncHandler(dashboardController.comparableSalesGrowth));

router.get("/kpi-explanations/:kpi", validate({ params: kpiExplanationParamsSchema }), asyncHandler(dashboardController.kpiExplanation));

export default router;
