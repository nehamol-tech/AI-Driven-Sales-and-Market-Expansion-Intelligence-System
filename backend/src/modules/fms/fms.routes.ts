import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { fmsDataQuerySchema, fmsFulfilmentQuerySchema } from "./fms.schema.js";
import * as fmsController from "./fms.controller.js";
import * as fmsFulfilmentController from "./fms-fulfilment.controller.js";

const router = Router();

router.use(requireAuth);

// Read-only proxy to the FMS Google Sheet via its Apps Script Web App. It
// returns raw sheet rows (every column, unfiltered), so it is limited to
// ADMIN/MANAGER — SALES_USER gets 403 and sees sales only through the
// aggregated, role-aware endpoints.
router.get("/data", requireRole("MANAGER"), validate({ query: fmsDataQuerySchema }), asyncHandler(fmsController.getData));

// Read-only Order Fulfilment view (FMS sheet workflow steps joined to
// existing synced SalesRecords) — the same customer-level detail as /data, so
// the same ADMIN/MANAGER restriction applies: SALES_USER gets 403 before the
// sheet is read. Reads only; never syncs or writes.
router.get(
  "/fulfilment",
  requireRole("MANAGER"), // ADMIN/MANAGER only — checked before the sheet is read
  validate({ query: fmsFulfilmentQuerySchema }),
  asyncHandler(fmsFulfilmentController.getFulfilment),
);

// Writes real SalesRecord/Account rows into this company's data — ADMIN-only,
// matching ad-connections.routes.ts's precedent for actions more sensitive
// than a plain read (there, connecting/disconnecting credentials; here,
// creating real business records). Still never writes anything back to the
// FMS Google Sheet itself — only reads from it (via the unmodified FmsClient)
// and writes to this app's own Postgres database.
// The raw (redacted) detail behind a failed sync — ADMIN only; every other response carries fixed text.
router.get("/sync-diagnostics", requireRole("ADMIN"), asyncHandler(fmsController.syncDiagnostics));

router.post("/sync", requireRole("ADMIN"), asyncHandler(fmsController.syncOrders));

// Historical import from the larger "FMS Response" sheet (Phase 4) — same
// ADMIN-only precedent as /sync, and same read-only-toward-FMS guarantee:
// only reads via the unmodified FmsClient, only writes to Postgres.
router.post("/sync-history", requireRole("ADMIN"), asyncHandler(fmsController.syncOrderHistory));

export default router;
