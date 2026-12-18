import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { answerQuestion, interpret } from "../../src/modules/bi-assistant/bi-assistant.service.js";

/*
 * Phase 2 routing fixes, end to end through the service with a fake database
 * (fictional names only):
 *  - "how many leads do we have" must not be answered with sales figures;
 *  - salesperson questions must not be answered as customer questions;
 *  - an outstanding TREND must not be answered with today's outstanding.
 */

const customers = [
  { id: "c1", name: "Example Hardwares" },
  { id: "c2", name: "Kestrel Tools" },
];

let seq = 0;
function fakePrisma(counts: Record<string, number> = {}) {
  const queries: string[] = [];
  const count = (k: string) => ({ count: async () => counts[k] ?? 0 });
  const tx = {
    $executeRawUnsafe: async () => 0,
    account: { findMany: async () => customers },
    $queryRaw: async (strings: TemplateStringsArray) => {
      queries.push(strings.join("?"));
      return [{ person: "Person A" }];
    },
    prospect: count("prospect"),
    leadScore: count("leadScore"),
    followUp: count("followUp"),
    adCampaign: count("adCampaign"),
    distributor: count("distributor"),
    companyTargetState: count("companyTargetState"),
  };
  const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
  return { prisma, queries, companyId: `routing-co-${++seq}` };
}

const TODAY = "2026-12-18";
const NOW = new Date("2026-12-18T06:00:00Z");

async function intentOf(question: string) {
  const { prisma, companyId } = fakePrisma();
  const r = await interpret(prisma, companyId, question, TODAY, null);
  return r.kind === "ready" ? r.params.intent : `clarify:${r.answer.title}`;
}

describe("Phase 2 routing fixes", () => {
  it.each([
    ["how many leads do we have", "app_module_records"],
    ["hot leads", "app_module_records"],
    ["advertising spend this month", "app_module_records"],
    ["monthly trend of outstanding", "outstanding_trend"],
    ["outstanding by month", "outstanding_trend"],
    ["inactive salesperson", "salesperson_activity"],
    ["which salespeople have no bills in the last 30 days", "salesperson_activity"],
    ["top salesperson", "salesperson_summary"],
    ["top 5 salespeople this month", "salesperson_summary"],
    ["top 10 customers taken by salesperson", "top_customers"],
    // unchanged neighbours
    ["outstanding and overdue balances", "outstanding"],
    ["customers with no orders in the last 90 days", "lapsed_customers"],
    ["sales by salesperson this month", "salesperson_summary"],
    ["total sales this month", "sales_summary"],
  ])("%j → %s", async (question, intent) => {
    expect(await intentOf(question)).toBe(intent);
  });

  it("'how many leads do we have' is answered from lead records, never with sales figures", async () => {
    const { prisma, queries, companyId } = fakePrisma();
    const { answer, params } = await answerQuestion(prisma, null, { companyId, role: "MANAGER", question: "How many leads do we have?", previous: null, now: NOW });
    expect(params.intent).toBe("app_module_records");
    expect(answer.answered).toBe(true);
    expect(answer.summary[0]).toMatch(/no lead \(prospect\) records/);
    expect(answer.figures.some((f) => f.unit === "INR")).toBe(false);
    expect(answer.dataCoverage).toBeUndefined(); // no sales date range involved
    // Only the salesperson-name lookup touched sales records; no totals were calculated.
    expect(queries.every((q) => q.includes("DISTINCT TRIM"))).toBe(true);
  });

  it("an outstanding trend is not answered with today's outstanding", async () => {
    const { prisma, companyId } = fakePrisma();
    const { answer } = await answerQuestion(prisma, null, { companyId, role: "MANAGER", question: "monthly trend of outstanding", previous: null, now: NOW });
    expect(answer.answered).toBe(false);
    expect(answer.intent).toBe("outstanding_trend");
    expect(answer.figures).toEqual([]);
    expect(answer.summary.join(" ")).toMatch(/keeps no record of past balances/);
    expect(answer.summary).toContain("No figures have been guessed.");
  });

  it("order frequency needs one customer: named → answered for that customer, missing → asks which", async () => {
    const { prisma, companyId } = fakePrisma();
    const named = await interpret(prisma, companyId, "how often does Example Hardwares order", TODAY, null);
    expect(named.kind).toBe("ready");
    if (named.kind === "ready") {
      expect(named.params.intent).toBe("customer_order_frequency");
      expect(named.params.customer).toEqual({ id: "c1", name: "Example Hardwares" });
      expect(named.params.periods).toEqual([]);
    }
    const missing = await interpret(prisma, companyId, "ordering frequency", TODAY, null);
    expect(missing.kind).toBe("clarify");
    if (missing.kind === "clarify") expect(missing.answer.title).toBe("Which customer?");
  });

  it("a follow-up 'what about Kestrel Tools' after order frequency switches customer, not intent", async () => {
    const { prisma, companyId } = fakePrisma();
    const prev = { intent: "customer_order_frequency" as const, periods: [], customer: { id: "c1", name: "Example Hardwares" }, salesperson: null };
    const r = await interpret(prisma, companyId, "what about Kestrel Tools", TODAY, prev);
    expect(r.kind).toBe("ready");
    if (r.kind === "ready") {
      expect(r.params.intent).toBe("customer_order_frequency");
      expect(r.params.customer?.name).toBe("Kestrel Tools");
    }
  });

  it("customer movers compare with the comparable earlier period when only one is named", async () => {
    const { prisma, companyId } = fakePrisma();
    const r = await interpret(prisma, companyId, "which customers are buying less this month", TODAY, null);
    expect(r.kind).toBe("ready");
    if (r.kind === "ready") {
      expect(r.params.intent).toBe("customer_movers");
      expect(r.params.periods[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-18" });
    }
  });
});
