import { z } from "zod";

export const biAskSchema = z
  .object({
  question: z
    .string()
    .trim()
    .min(2, "Please type a question")
    .max(500, "Questions are limited to 500 characters")
    // Control characters have no place in a question (and would end up in the audit trail).
    .refine((q) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(q), "The question contains invalid characters"),
  conversationId: z.string().regex(/^[a-z0-9]{20,40}$/, "Invalid conversation id").nullish(),
  })
  .strict();
export type BiAskBody = z.infer<typeof biAskSchema>;

/** Conversation / message ids are cuids: lowercase letters and digits only. */
const cuid = z.string().regex(/^[a-z0-9]{20,40}$/, "Invalid id");
export const biIdParamsSchema = z.object({ id: cuid });
export const biBillParamsSchema = z.object({ billNo: z.string().trim().regex(/^\d{1,7}$/, "Bill No. must be a number") });
export const biEvidenceQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});
