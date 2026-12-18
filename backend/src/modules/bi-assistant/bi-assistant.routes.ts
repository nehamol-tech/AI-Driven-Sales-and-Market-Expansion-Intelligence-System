import { Router } from "express";
import rateLimit from "express-rate-limit";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { assistantRateLimiter } from "../../middleware/rate-limit.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { asyncHandler } from "../../lib/async-handler.js";
import * as controller from "./bi-assistant.controller.js";
import { biAskSchema, biBillParamsSchema, biEvidenceQuerySchema, biIdParamsSchema } from "./bi-assistant.schema.js";

const router = Router();

/** Read endpoints (history, evidence pages, bill detail): generous, but bounded against scraping. */
const biReadRateLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false, message: { error: { message: "Too many requests — please wait a minute." } } });

/**
 * Business assistant: ADMIN and MANAGER only. Salespeople are excluded until
 * the sheet's "Order Taken" names are verifiably mapped to user accounts
 * (then SALES_USER can be limited to their own customers server-side).
 * Conversations and evidence are additionally scoped to the asking user.
 */
router.use(requireAuth, requireRole("MANAGER"));

router.post("/ask", assistantRateLimiter, validate({ body: biAskSchema }), asyncHandler(controller.ask));
router.get("/conversations", biReadRateLimiter, asyncHandler(controller.listConversations));
router.get("/conversations/:id", biReadRateLimiter, validate({ params: biIdParamsSchema }), asyncHandler(controller.getConversation));
router.get("/messages/:id/evidence", biReadRateLimiter, validate({ params: biIdParamsSchema, query: biEvidenceQuerySchema }), asyncHandler(controller.getEvidence));
router.get("/bills/:billNo", biReadRateLimiter, validate({ params: biBillParamsSchema }), asyncHandler(controller.getBill));

export default router;
