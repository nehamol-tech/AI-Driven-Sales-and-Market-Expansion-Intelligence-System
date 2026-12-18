import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { leadScoringRateLimiter } from "../../middleware/rate-limit.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { asyncHandler } from "../../lib/async-handler.js";
import {
  opportunitiesQuerySchema,
  opportunityAccountsQuerySchema,
  overdueAccountsQuerySchema,
  overdueBillDetailParamsSchema,
  overdueCustomerBillsParamsSchema,
  overdueCustomerBillsQuerySchema,
} from "./opportunities.schema.js";
import * as opportunitiesService from "./opportunities.service.js";
import * as opportunitiesController from "./opportunities.controller.js";

const router = Router();

router.use(requireAuth);

/** Reads the raw (pre-validation) `force` query param as a boolean, without depending on `validate` having run yet. Mirrors sales-agent.routes.ts's isForceRequested exactly. */
export function isForceRequested(req: Request): boolean {
  return req.query.force === "true";
}

/**
 * `force=true` bypasses the cache and always triggers a real AI call, so —
 * mirroring Phase 3A's force-regenerate RBAC exactly — it's restricted to
 * ADMIN/MANAGER. A plain GET (cache hit, or a normal lazy generate-if-stale)
 * is open to every authenticated role, same risk profile as viewing the
 * existing Leads board / today's priorities.
 */
export function requireRoleIfForce(req: Request, res: Response, next: NextFunction): void {
  if (!isForceRequested(req)) {
    next();
    return;
  }
  requireRole("ADMIN", "MANAGER")(req, res, next);
}

/**
 * Only applies the AI-cost rate limiter to requests that will actually
 * trigger generation (cache miss or force=true) — a cache hit never calls
 * AI, so it must never count against the limit. Reuses
 * `leadScoringRateLimiter` rather than a dedicated limiter: this endpoint's
 * cost profile is identical to /sales-agent/today (at most one batched AI
 * call per company per day, or on an explicit force), so a separate limiter
 * would just duplicate the same budget under a different name.
 */
export function rateLimitIfGenerating(req: Request, res: Response, next: NextFunction): void {
  const companyId = req.user?.companyId;
  if (!companyId) {
    next();
    return;
  }
  const force = isForceRequested(req);
  if (opportunitiesService.willRequireGeneration(companyId, force)) {
    leadScoringRateLimiter(req, res, next);
    return;
  }
  next();
}

router.get(
  "/",
  requireRoleIfForce,
  rateLimitIfGenerating,
  validate({ query: opportunitiesQuerySchema }),
  asyncHandler(opportunitiesController.list),
);

// One card's full list, paged. Same access as GET / (every signed-in role)
// and the same rate limit when it has to generate — it never accepts
// force, so it can only ever trigger the ordinary once-a-day generation.
router.get(
  "/accounts",
  rateLimitIfGenerating,
  validate({ query: opportunityAccountsQuerySchema }),
  asyncHandler(opportunitiesController.listAccounts),
);

// Accounts with overdue payments — read-only from the FMS payment sheet,
// separate from the opportunity types. Receivables are ADMIN/MANAGER only:
// SALES_USER gets 403 before the Account_Process sheet is read. Same
// rate-limit rule as the lists above (it reads today's opportunity snapshot).
router.get(
  "/overdue",
  requireRole("MANAGER"), // receivables: ADMIN/MANAGER only, before any sheet read
  rateLimitIfGenerating,
  validate({ query: overdueAccountsQuerySchema }),
  asyncHandler(opportunitiesController.listOverdue),
);

// One bill's details and one overdue customer's bills — read-only from the
// FMS payment sheet, same access as /overdue (ADMIN/MANAGER). Neither generates opportunities.
router.get(
  "/overdue/bills/:billNo",
  requireRole("MANAGER"),
  validate({ params: overdueBillDetailParamsSchema }),
  asyncHandler(opportunitiesController.getOverdueBillDetail),
);
router.get(
  "/overdue/:accountId/bills",
  requireRole("MANAGER"),
  validate({ params: overdueCustomerBillsParamsSchema, query: overdueCustomerBillsQuerySchema }),
  asyncHandler(opportunitiesController.listOverdueCustomerBills),
);

export default router;
