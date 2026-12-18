import { Router } from "express";
import type { AIStatusDTO } from "@ai-sales/shared";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { getAIConfiguration } from "../../lib/ai/ai-provider.factory.js";
import { env } from "../../config/env.js";

const router = Router();
router.use(requireAuth);

/** Whether a real AI model is connected, so the UI never implies AI when every answer is rule-based. */
router.get("/status", (_req, res) => {
  const config = getAIConfiguration();
  const body: AIStatusDTO = {
    configured: config.configured,
    provider: config.provider,
    reason: config.reason,
    externalDataApproved: env.EXTERNAL_AI_DATA_APPROVED === true,
  };
  res.json(body);
});

export default router;
