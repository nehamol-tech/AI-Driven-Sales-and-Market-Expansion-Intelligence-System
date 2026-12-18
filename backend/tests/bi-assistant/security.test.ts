import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";
import { ask, getConversation, getEvidencePage, interpret, listConversations } from "../../src/modules/bi-assistant/bi-assistant.service.js";
import { salesWhere } from "../../src/modules/bi-assistant/tools.js";
import { NotFoundError } from "../../src/lib/errors.js";

// Fictional names only.
const customers = [
  { id: "c1", name: "Example Hardwares" },
  { id: "c2", name: "Demo Weld Products" },
  { id: "c3", name: "Top Engineering" },
  { id: "c8", name: "S K Trading Co" },
  { id: "c9", name: "S.K.Trading Co" },
];

let companySeq = 0;
function fake(opts: { conversations?: { id: string; companyId: string; userId: string }[] } = {}) {
  const transaction = vi.fn(async (fn: (tx: unknown) => unknown) =>
    fn({
      $executeRawUnsafe: async () => 0,
      account: { findMany: async () => customers },
      $queryRaw: async () => [{ person: "Ravi" }],
    }),
  );
  const conversations = opts.conversations ?? [];
  const own = (w: { id?: string; companyId: string; userId: string }) => conversations.find((c) => (!w.id || c.id === w.id) && c.companyId === w.companyId && c.userId === w.userId) ?? null;
  const prisma = {
    $transaction: transaction,
    biConversation: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; companyId: string; userId: string } }) => own(where)),
      findMany: vi.fn(async ({ where }: { where: { companyId: string; userId: string } }) => conversations.filter((c) => c.companyId === where.companyId && c.userId === where.userId).map((c) => ({ ...c, title: "t", updatedAt: new Date(), _count: { messages: 1 } }))),
      create: vi.fn(),
      update: vi.fn(),
    },
    biMessage: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; conversation?: { companyId: string; userId: string } } }) =>
        where.conversation && !own({ companyId: where.conversation.companyId, userId: where.conversation.userId }) ? null : { evidence: { kind: "sales_records", ids: [] }, params: null },
      ),
      create: vi.fn(),
    },
  };
  return { prisma: prisma as unknown as PrismaClient, raw: prisma, companyId: `company-${++companySeq}` };
}

describe("conversation ownership is enforced on the server", () => {
  const theirs = { id: "convofanotheruser0000001", companyId: "co", userId: "other-user" };

  it("cannot continue another user's conversation", async () => {
    const { prisma, raw } = fake({ conversations: [theirs] });
    await expect(ask(prisma, null, { companyId: "co", userId: "me", role: "MANAGER", question: "total sales", conversationId: theirs.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(raw.$transaction).not.toHaveBeenCalled(); // refused before any data is read
    expect(raw.biMessage.create).not.toHaveBeenCalled();
  });

  it("cannot read another user's conversation or evidence (404, not 403 — no existence leak)", async () => {
    const { prisma, raw } = fake({ conversations: [theirs] });
    await expect(getConversation(prisma, "co", "me", theirs.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getEvidencePage(prisma, "co", "me", "messageid0000000000001", 1, 25)).rejects.toBeInstanceOf(NotFoundError);
    expect(raw.biMessage.findFirst.mock.calls[0][0].where).toMatchObject({ conversation: { companyId: "co", userId: "me" } });
  });

  it("lists only the asking user's conversations, in their own company", async () => {
    const { prisma, raw } = fake({ conversations: [theirs, { id: "mine000000000000000001", companyId: "co", userId: "me" }] });
    const list = await listConversations(prisma, "co", "me");
    expect(list.map((c) => c.id)).toEqual(["mine000000000000000001"]);
    expect(raw.biConversation.findMany.mock.calls[0][0].where).toEqual({ companyId: "co", userId: "me" });
  });

  it("another company's conversation with the same user id is not visible", async () => {
    const { prisma } = fake({ conversations: [{ id: "x00000000000000000000001", companyId: "other-co", userId: "me" }] });
    await expect(getConversation(prisma, "co", "me", "x00000000000000000000001")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("customer clarification (interpret)", () => {
  const today = "2026-12-17";

  it("a misspelt customer name asks 'did you mean' instead of answering for all customers", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, "sales of exmaple hardwares last month", today, null);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") {
      expect(r.answer.figures).toEqual([]);
      expect(r.answer.clarification?.options.map((o) => o.label)).toEqual(["Example Hardwares", "None of these — all customers"]);
      expect(r.answer.clarification?.options[0].question).toContain('"Example Hardwares"');
      expect(r.answer.clarification?.options[1].question.toLowerCase()).not.toContain("exmaple");
    }
  });

  it("choosing a suggestion resolves exactly that customer", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, 'sales of "Example Hardwares" last month', today, null);
    expect(r.kind === "ready" && r.params.customer).toEqual({ id: "c1", name: "Example Hardwares" });
  });

  it("a quoted name that matches no record is reported, not guessed", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, 'sales of "Zzyzx Unknown Agencies"', today, null);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") expect(r.answer.clarification?.prompt).toContain("No customer record is named");
  });

  it("split accounts ask which record, and each option resolves to one record", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, "outstanding for sk trading", today, null);
    expect(r.kind).toBe("clarify");
    if (r.kind !== "clarify") return;
    const options = r.answer.clarification!.options;
    expect(options.map((o) => o.label).sort()).toEqual(["S K Trading Co", "S.K.Trading Co"]);
    for (const o of options) {
      const chosen = await interpret(prisma, companyId, o.question, today, null);
      expect(chosen.kind === "ready" && chosen.params.customer?.name).toBe(o.label);
    }
  });

  it("a partial name is confirmed, not selected", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, "sales of demo weld last month", today, null);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") expect(r.answer.clarification?.prompt).toContain("only part of a customer name");
  });

  it("a misspelt name containing 'Products' is asked about, not answered as a product question", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, "sales of demo weld prodcts last month", today, null);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") expect(r.answer.clarification?.options.map((o) => o.label)).toContain("Demo Weld Products");
  });

  it("a name made only of common words matches when typed in full", async () => {
    const { prisma, companyId } = fake();
    const r = await interpret(prisma, companyId, "sales of top engineering last month", today, null);
    expect(r.kind === "ready" && r.params.customer?.id).toBe("c3");
  });

  it("ordinary questions are not mistaken for customer names", async () => {
    const { prisma, companyId } = fake();
    for (const q of ["total sales this financial year", "compare this month with last month", "outstanding and overdue balances", "monthly sales trend"]) {
      const r = await interpret(prisma, companyId, q, today, null);
      expect(r.kind, q).toBe("ready");
    }
  });
});

describe("SQL is parameterised", () => {
  it("user-supplied text never becomes SQL", () => {
    const evil = `x'; DROP TABLE "SalesRecord"; --`;
    const sql = salesWhere("company-1", { from: "2026-12-01", to: "2026-12-17", label: "" }, { salesperson: evil, accountId: evil });
    expect(sql.sql).not.toContain("DROP");
    expect(sql.values).toContain(evil);
  });
});

describe("the assistant's query code cannot write", () => {
  const src = (f: string) => readFileSync(fileURLToPath(new URL(`../../src/modules/bi-assistant/${f}`, import.meta.url)), "utf8");
  const WRITE = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\$executeRaw(?!Unsafe\("SET TRANSACTION READ ONLY"\))|INSERT\s|UPDATE\s+"|DELETE\s+FROM|DROP\s|ALTER\s|TRUNCATE/i;

  it.each(["tools.ts", "period.ts", "intent.ts", "entity-resolver.ts", "sync-state.ts"])("%s has no write operations", (f) => {
    expect(src(f)).not.toMatch(WRITE);
  });

  it("read-only.ts only issues SET TRANSACTION READ ONLY", () => {
    const s = src("read-only.ts");
    expect(s).toContain('$executeRawUnsafe("SET TRANSACTION READ ONLY")');
    expect(s.replace('$executeRawUnsafe("SET TRANSACTION READ ONLY")', "")).not.toMatch(WRITE);
  });

  it("the service writes only its own conversation/message tables", () => {
    const writes = [...src("bi-assistant.service.ts").matchAll(/prisma\.(\w+)\.(create|update|upsert|delete|createMany|updateMany|deleteMany)\(/g)].map((m) => m[1]);
    expect(new Set(writes)).toEqual(new Set(["biConversation", "biMessage"]));
    expect(src("bi-assistant.service.ts")).not.toMatch(/\$executeRaw|tx\.\w+\.(create|update|upsert|delete)/);
  });
});
