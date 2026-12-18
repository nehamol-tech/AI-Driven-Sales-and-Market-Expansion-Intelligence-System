import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { UnauthorizedError } from "../../lib/errors.js";
import { logAudit } from "../audit/audit.service.js";
import { getCachedFmsClient } from "../fms/fms-client.factory.js";
import * as service from "./bi-assistant.service.js";
import { biEvidenceQuerySchema, type BiAskBody } from "./bi-assistant.schema.js";

function requireUser(req: Request) {
  if (!req.user) throw new UnauthorizedError("Authentication required");
  return req.user;
}

export async function ask(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const body = req.body as BiAskBody;
  const message = await service.ask(prisma, getCachedFmsClient(), {
    companyId: user.companyId,
    userId: user.id,
    role: user.role,
    question: body.question,
    conversationId: body.conversationId ?? null,
  });
  // Every question is stored in full in BiMessage; the audit log records who asked what, when.
  await logAudit({
    userId: user.id,
    action: "BI_ASSISTANT_QUESTION",
    entityType: "BiMessage",
    entityId: message.id,
    metadata: { conversationId: message.conversationId, intent: message.answer.intent, answered: message.answer.answered, method: "RULE_BASED" },
    ipAddress: req.ip ?? null,
  });
  res.status(200).json(message);
}

export async function listConversations(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  res.json(await service.listConversations(prisma, user.companyId, user.id));
}

export async function getConversation(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  res.json(await service.getConversation(prisma, user.companyId, user.id, String(req.params.id)));
}

export async function getEvidence(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const { page, pageSize } = biEvidenceQuerySchema.parse(req.query);
  res.json(await service.getEvidencePage(prisma, user.companyId, user.id, String(req.params.id), page, pageSize));
}

export async function getBill(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  res.json(await service.getBillDetail(prisma, user.companyId, String(req.params.billNo)));
}
