/**
 * Business assistant — rule-based, read-only. Parses a question, carries
 * context from the previous question in the same conversation, runs one
 * read-only query tool, and stores the question + answer + evidence for
 * audit. No AI provider is called and no customer data leaves the server.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type { Role } from "@ai-sales/shared";
import type { BiAnswerDTO, BiBillDetailDTO, BiConversationDTO, BiConversationSummaryDTO, BiEvidencePageDTO, BiMessageDTO } from "@ai-sales/shared";
import { NotFoundError } from "../../lib/errors.js";
import { addMonthsToKey, indiaDateKey } from "../../lib/india-date.js";
import type { FmsClient } from "../fms/fms.client.js";
import { buildEntityIndex, findEntity, suggestEntities, type EntityMatch, type NamedEntity } from "./entity-resolver.js";
import { detectIntent, type BiIntent } from "./intent.js";
import { defaultPeriod, parsePeriods, rangeLabel, type Period } from "./period.js";
import { prefetchSheets } from "./prefetch.js";
import { buildDataCoverage, coverageLimitations, storedSalesRange } from "./data-coverage.js";
import { runReadOnly } from "./read-only.js";
import { salesSource, type StoredEvidence } from "./tools.js";
import { CUSTOMER_INTENTS, CUSTOMER_REQUIRED_INTENTS, NO_PERIOD_INTENTS, toolFor, type ReadyQuestion, type StoredParams } from "./registry.js";

export type { StoredParams } from "./registry.js";

export interface AskInput {
  companyId: string;
  userId: string;
  /** The asker's current role (re-read from the database by requireAuth); each tool lists the roles that may use it. */
  role: Role;
  question: string;
  conversationId?: string | null;
  now?: Date;
}

const EXAMPLES = [
  "Total sales this financial year",
  "Sales last month compared with the month before",
  "Top 10 customers in FY 2025-26",
  "Monthly sales trend for the last 12 months",
  "Tell me about Example Traders",
  "Outstanding and overdue balances",
  "Customers with no orders in the last 90 days",
  "Sales by salesperson this month",
  "Bill 3952",
  "When was the data last synced?",
  "How many new customers this financial year?",
  "Which customers are buying less than last month?",
  "Which salespeople have no bills in the last 30 days?",
  "How often does Example Traders order?",
];

function baseAnswer(intent: string, title: string): BiAnswerDTO {
  return {
    intent,
    method: "RULE_BASED",
    answered: false,
    title,
    summary: [],
    figures: [],
    calculation: [],
    dateRanges: [],
    periodAssumed: false,
    sources: [],
    chart: null,
    table: null,
    evidence: null,
    notes: [],
    clarification: null,
    context: { customer: null, salesperson: null },
  };
}

function mentionRegex(mention: string): RegExp {
  const words = mention.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(words.join("[^a-z0-9]*"), "i");
}

export function stripMention(question: string, mention: string): string {
  return question.replace(mentionRegex(mention), " ").replace(/["“”]/g, " ");
}

/** The question with the ambiguous phrase replaced by one exact, quoted customer name (quoted names are matched exactly). */
export function replaceMention(question: string, mention: string, name: string): string {
  const re = mentionRegex(mention);
  return re.test(question) ? question.replace(re, () => `"${name}"`) : `${question} "${name}"`;
}

let customerCache: { companyId: string; at: number; entities: NamedEntity[] } | null = null;
async function loadCustomers(prisma: PrismaClient, companyId: string): Promise<NamedEntity[]> {
  if (customerCache && customerCache.companyId === companyId && Date.now() - customerCache.at < 60_000) return customerCache.entities;
  const entities = await runReadOnly(prisma, (tx) => tx.account.findMany({ where: { companyId }, select: { id: true, name: true }, orderBy: { name: "asc" } }));
  customerCache = { companyId, at: Date.now(), entities };
  return entities;
}

async function loadSalespeople(prisma: PrismaClient, companyId: string): Promise<NamedEntity[]> {
  const rows = await runReadOnly(prisma, (tx) =>
    tx.$queryRaw<{ person: string }[]>`
      SELECT DISTINCT TRIM(s."metadata"->'fms'->>'orderTaken') AS person FROM "SalesRecord" s
      WHERE s."companyId" = ${companyId} AND s."cancelledAt" IS NULL AND NULLIF(TRIM(s."metadata"->'fms'->>'orderTaken'), '') IS NOT NULL`,
  );
  // id is the exact trimmed value: names differing only in case stay separate (and a question matching both is ambiguous).
  return rows.map((r) => ({ id: r.person, name: r.person }));
}

function lastTwelveMonths(today: string): Period {
  const from = `${addMonthsToKey(today.slice(0, 7), -11)}-01`;
  return { from, to: today, label: `Last 12 months (${rangeLabel(from, today)})` };
}

/** Decides intent, periods, customer and salesperson — including what is carried from the previous question. */
export async function interpret(
  prisma: PrismaClient,
  companyId: string,
  question: string,
  today: string,
  previous: StoredParams | null,
): Promise<
  | ReadyQuestion
  | { kind: "clarify"; answer: BiAnswerDTO; params: StoredParams }
> {
  const raw = detectIntent(question);
  const parsed = parsePeriods(question, today);
  const notes: string[] = [];

  const [customers, people] = await Promise.all([loadCustomers(prisma, companyId), loadSalespeople(prisma, companyId)]);
  const customerMatch: EntityMatch<NamedEntity> =
    raw.intent === "bill_lookup" || raw.intent === "help" || raw.intent === "data_freshness" ? { status: "none" } : findEntity(question, buildEntityIndex(customers));
  // Detect the intent from the question without the customer's name, so a name like "… Products" or "… Traders" can't trigger an intent.
  const det = customerMatch.status === "none" ? raw : detectIntent(stripMention(question, customerMatch.matchedText));
  let personMatch: EntityMatch<NamedEntity> = { status: "none" };
  if (det.salespersonCue || det.intent === "salesperson_summary" || det.intent === null || det.intent === "top_customers") {
    personMatch = findEntity(question, buildEntityIndex(people), 3);
    // A salesperson match needs an explicit cue unless the name is the whole subject.
    if (personMatch.status === "matched" && !det.salespersonCue && det.intent !== null) personMatch = { status: "none" };
  }

  let intent: BiIntent | null = det.intent;
  const prevUsable = previous && previous.intent !== "unanswered" && previous.intent !== "help" ? previous : null;
  if (!intent && prevUsable) {
    intent = prevUsable.intent as BiIntent;
    if (customerMatch.status !== "none" && ["top_customers", "lapsed_customers", "data_freshness", "bill_lookup", "salesperson_summary", "salesperson_activity", "customer_counts", "customer_movers", "app_module_records"].includes(intent)) intent = "customer_profile";
  }
  if (!intent && customerMatch.status !== "none") intent = "customer_profile";
  if (!intent && personMatch.status === "matched") intent = "sales_summary";
  if (!intent && parsed.explicit) intent = "sales_summary";

  const params: StoredParams = { intent: intent ?? "unanswered", periods: [], customer: null, salesperson: null };

  // No exact customer match: if part of the question looks like a misspelt customer name, ask — never pick one, and never
  // silently answer for all customers instead.
  // Product / fulfilment questions are included: a misspelt name such as "… Prodcts" must be asked about, not answered as a product question.
  if (customerMatch.status === "none" && personMatch.status !== "matched" && !det.refersBack && (intent === null || CUSTOMER_INTENTS.has(intent) || intent === "product_question" || intent === "fulfilment_question")) {
    const quoted = /["“”]([^"“”]{3,})["“”]/.exec(question);
    const suggestion = suggestEntities(question, buildEntityIndex(customers));
    if (suggestion || quoted) {
      const mention = suggestion?.mention ?? quoted![1];
      const ans = baseAnswer(intent ?? "unanswered", "Which customer?");
      ans.summary = ["No figures are shown until the customer is clear."];
      const options = (suggestion?.candidates ?? []).map((c) => ({ label: c.name, question: replaceMention(question, mention, c.name) }));
      if (intent && !CUSTOMER_REQUIRED_INTENTS.has(intent) && intent !== "product_question" && intent !== "fulfilment_question") {
        const allCustomers = stripMention(question, mention).replace(/\b(for|of|from|by)\s*$/i, "").replace(/\s+/g, " ").trim();
        if (allCustomers.length >= 2) options.push({ label: "None of these — all customers", question: allCustomers });
      }
      ans.clarification = {
        prompt: suggestion
          ? `"${mention}" does not exactly match any customer record. Did you mean one of these?`
          : `No customer record is named "${mention}". Please check the spelling as it appears in the sales records.`,
        options,
      };
      return { kind: "clarify", answer: ans, params: { ...params, intent: "unanswered" } };
    }
  }
  if (!intent) return { kind: "ready", params, periodAssumed: false, notes, topN: 10, days: 90, billNo: null, explicitPeriods: 0, question };

  // Customer: from the question, else carried from the previous question when the user refers back.
  if (customerMatch.status === "ambiguous") {
    const ans = baseAnswer(intent, "Which customer?");
    ans.clarification = {
      prompt: customerMatch.partial
        ? `"${customerMatch.matchedText}" is only part of a customer name. Did you mean ${customerMatch.candidates.length === 1 ? "this customer" : "one of these"}?`
        : `"${customerMatch.matchedText}" matches ${customerMatch.candidates.length} separate customer records. Which one did you mean? (Records are never combined automatically — if two are the same business entered under different spellings, ask about each one.)`,
      options: customerMatch.candidates.slice(0, 12).map((c) => ({ label: c.name, question: replaceMention(question, customerMatch.matchedText, c.name) })),
    };
    ans.summary = ["No figures are shown until the customer is clear."];
    return { kind: "clarify", answer: ans, params: { ...params, intent: "unanswered" } };
  }
  if (customerMatch.status === "matched" && CUSTOMER_INTENTS.has(intent)) params.customer = { id: customerMatch.entity.id, name: customerMatch.entity.name };
  else if (prevUsable?.customer && CUSTOMER_INTENTS.has(intent) && (det.refersBack || det.intent === null || (CUSTOMER_REQUIRED_INTENTS.has(intent) && customerMatch.status === "none"))) {
    params.customer = prevUsable.customer;
    notes.push(`Customer carried over from your previous question: ${prevUsable.customer.name}.`);
  }
  if (personMatch.status === "matched") params.salesperson = personMatch.entity.name;
  else if (prevUsable?.salesperson && (det.refersBack || det.intent === null) && !CUSTOMER_REQUIRED_INTENTS.has(intent)) {
    params.salesperson = prevUsable.salesperson;
    notes.push(`Salesperson carried over from your previous question: ${prevUsable.salesperson}.`);
  }

  if (CUSTOMER_REQUIRED_INTENTS.has(intent) && !params.customer) {
    const ans = baseAnswer(intent, "Which customer?");
    ans.summary = ["I could not find a customer name from the customer records in your question, so nothing is shown. Please type the customer's name as it appears in the sales records."];
    return { kind: "clarify", answer: ans, params: { ...params, intent: "unanswered" } };
  }

  // Periods.
  let periodAssumed = false;
  if (parsed.explicit) params.periods = parsed.periods;
  else if (NO_PERIOD_INTENTS.has(intent)) params.periods = [];
  else if (prevUsable && prevUsable.periods.length > 0) {
    params.periods = [prevUsable.periods[0]];
    periodAssumed = true;
    notes.push(`No period named — using the same period as your previous question: ${prevUsable.periods[0].label}.`);
  } else {
    params.periods = [intent === "sales_trend" ? lastTwelveMonths(today) : defaultPeriod(today)];
    periodAssumed = true;
    notes.push(`No period named — using ${intent === "sales_trend" ? "the last 12 months" : "the current financial year to date"}: ${params.periods[0].label}.`);
  }
  return { kind: "ready", params, periodAssumed, notes, topN: det.topN ?? 10, days: det.days ?? 90, billNo: det.billNo, explicitPeriods: parsed.explicit ? parsed.periods.length : 0, question };
}

function helpAnswer(): BiAnswerDTO {
  const a = baseAnswer("help", "What I can answer");
  a.answered = true;
  a.summary = [
    "I answer questions by calculating directly from your sales records and the authorized FMS sheets. Every answer shows the calculation, the exact date range, the sources with their sync time, and the bills behind each figure.",
    "This assistant is rule-based: no AI service is used and no data leaves the server.",
  ];
  a.clarification = { prompt: "Try one of these:", options: EXAMPLES.map((q) => ({ label: q, question: q })) };
  return a;
}

function unansweredAnswer(question: string, intent: string, reason: string): BiAnswerDTO {
  const a = baseAnswer(intent, "Not answered");
  a.summary = [reason, "No figures have been guessed."];
  a.clarification = { prompt: "Questions I can answer:", options: EXAMPLES.slice(0, 6).map((q) => ({ label: q, question: q })) };
  void question;
  return a;
}

function toEvidenceJson(e: StoredEvidence | null): Prisma.InputJsonValue | undefined {
  return e ? (e as unknown as Prisma.InputJsonValue) : undefined;
}

/** Interprets one question and calculates its answer. Read-only: stores nothing (ask() does that). */
export async function answerQuestion(
  prisma: PrismaClient,
  fms: FmsClient | null,
  input: { companyId: string; role: Role; question: string; previous: StoredParams | null; now: Date },
): Promise<{ answer: BiAnswerDTO; evidence: StoredEvidence | null; params: StoredParams }> {
  const { now, question, previous } = input;
  const today = indiaDateKey(now);
  let answer: BiAnswerDTO;
  let evidence: StoredEvidence | null = null;
  let params: StoredParams;

  const interpreted = await interpret(prisma, input.companyId, question, today, previous);
  if (interpreted.kind === "clarify") {
    answer = interpreted.answer;
    params = interpreted.params;
  } else {
    params = interpreted.params;
    const spec = params.intent === "unanswered" ? null : toolFor(params.intent);
    if (spec && !spec.roles.includes(input.role)) {
      answer = unansweredAnswer(question, params.intent, "This question isn't available for your role.");
    } else if (spec?.kind === "help") answer = helpAnswer();
    else if (!spec) answer = unansweredAnswer(question, "unanswered", "I couldn't match this question to one of the calculations I support.");
    else if (spec.kind === "not_supported") {
      answer = unansweredAnswer(question, params.intent, spec.reason);
    } else {
      // Live sheet reads happen before the read-only transaction opens (never inside it).
      const sheets = await prefetchSheets(fms, spec.sheets);
      // Date coverage is read in the same read-only transaction, for period-based answers from the sales records only.
      const withCoverage = spec.takesPeriod && spec.sources.includes("sales_database");
      const { result, range } = await runReadOnly(prisma, async (tx) => ({
        result: await spec.run({ tx, companyId: input.companyId, today, now, fms: sheets }, interpreted),
        range: withCoverage ? await storedSalesRange(tx, input.companyId) : null,
      }));
      if (!result) answer = unansweredAnswer(question, params.intent, "I couldn't work out which bill or figure you meant.");
      else {
        answer = { ...result.answer, method: "RULE_BASED", periodAssumed: interpreted.periodAssumed, context: { customer: params.customer, salesperson: params.salesperson } };
        answer.notes = [...interpreted.notes, ...answer.notes];
        const salesSrc = answer.sources.find((x) => x.kind === "database");
        if (salesSrc && salesSrc.syncState !== "fresh") answer.notes.unshift(`Data freshness: ${salesSrc.syncMessage}`);
        if (range) {
          // After run(): compare_periods stores both periods on params.
          answer.dataCoverage = buildDataCoverage(params.periods, range);
          answer.limitations = coverageLimitations(answer.dataCoverage);
        }
        evidence = result.evidence;
      }
    }
  }

  return { answer, evidence, params };
}

export async function ask(prisma: PrismaClient, fms: FmsClient | null, input: AskInput): Promise<BiMessageDTO> {
  const started = Date.now();
  const now = input.now ?? new Date();
  const question = input.question.trim();

  // Conversation ownership is checked on the server: a user can only continue their own conversation.
  let conversation = input.conversationId
    ? await prisma.biConversation.findFirst({ where: { id: input.conversationId, companyId: input.companyId, userId: input.userId } })
    : null;
  if (input.conversationId && !conversation) throw new NotFoundError("Conversation not found");
  const previousMessage = conversation
    ? await prisma.biMessage.findFirst({ where: { conversationId: conversation.id }, orderBy: { createdAt: "desc" }, select: { params: true } })
    : null;
  const previous = (previousMessage?.params as unknown as StoredParams | undefined) ?? null;

  const { answer, evidence, params } = await answerQuestion(prisma, fms, { companyId: input.companyId, role: input.role, question, previous, now });

  if (!conversation) {
    conversation = await prisma.biConversation.create({ data: { companyId: input.companyId, userId: input.userId, title: question.slice(0, 120) } });
  } else {
    await prisma.biConversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } });
  }
  const message = await prisma.biMessage.create({
    data: {
      conversationId: conversation.id,
      question,
      intent: answer.answered ? params.intent : params.intent === "unanswered" ? "unanswered" : `${params.intent}:unanswered`,
      params: params as unknown as Prisma.InputJsonValue,
      answer: answer as unknown as Prisma.InputJsonValue,
      evidence: toEvidenceJson(evidence),
      durationMs: Date.now() - started,
    },
  });
  return { id: message.id, conversationId: conversation.id, question, answer, createdAt: message.createdAt.toISOString() };
}

export async function listConversations(prisma: PrismaClient, companyId: string, userId: string): Promise<BiConversationSummaryDTO[]> {
  const rows = await prisma.biConversation.findMany({
    where: { companyId, userId },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: { id: true, title: true, updatedAt: true, _count: { select: { messages: true } } },
  });
  return rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updatedAt.toISOString(), messageCount: r._count.messages }));
}

export async function getConversation(prisma: PrismaClient, companyId: string, userId: string, id: string): Promise<BiConversationDTO> {
  const c = await prisma.biConversation.findFirst({
    where: { id, companyId, userId },
    select: { id: true, title: true, messages: { orderBy: { createdAt: "asc" }, select: { id: true, question: true, answer: true, createdAt: true } } },
  });
  if (!c) throw new NotFoundError("Conversation not found");
  return {
    id: c.id,
    title: c.title,
    messages: c.messages.map((m) => ({ id: m.id, conversationId: c.id, question: m.question, answer: m.answer as unknown as BiAnswerDTO, createdAt: m.createdAt.toISOString() })),
  };
}

const SALES_EVIDENCE_COLUMNS: BiEvidencePageDTO["columns"] = [
  { key: "billNo", label: "Bill No.", unit: "text" },
  { key: "date", label: "Sale date (dispatched)", unit: "date" },
  { key: "customer", label: "Customer", unit: "text" },
  { key: "amount", label: "Bill amount", unit: "INR" },
  { key: "orderTaken", label: "Order taken by", unit: "text" },
  { key: "status", label: "Status", unit: "text" },
  { key: "recordId", label: "Record ID", unit: "text" },
];

export async function getEvidencePage(prisma: PrismaClient, companyId: string, userId: string, messageId: string, page: number, pageSize: number): Promise<BiEvidencePageDTO> {
  const m = await prisma.biMessage.findFirst({ where: { id: messageId, conversation: { companyId, userId } }, select: { evidence: true } });
  if (!m || !m.evidence) throw new NotFoundError("No evidence stored for this answer");
  const ev = m.evidence as unknown as StoredEvidence;
  const start = (page - 1) * pageSize;
  if (ev.kind === "sheet_rows") {
    return { messageId, kind: ev.kind, columns: ev.columns, rows: ev.rows.slice(start, start + pageSize), page, pageSize, total: ev.rows.length };
  }
  const slice = ev.ids.slice(start, start + pageSize);
  const records = await runReadOnly(prisma, (tx) =>
    tx.salesRecord.findMany({
      where: { companyId, id: { in: slice } },
      select: { id: true, date: true, customerName: true, orderValue: true, cancelledAt: true, externalRef: true, metadata: true, account: { select: { name: true } } },
    }),
  );
  const byId = new Map(records.map((r) => [r.id, r]));
  const rows = slice.map((id) => {
    const r = byId.get(id);
    if (!r) return { billNo: null, date: null, customer: null, amount: null, orderTaken: null, status: "Record no longer exists", recordId: id };
    const fmsMeta = ((r.metadata as { fms?: Record<string, unknown> } | null)?.fms ?? {}) as Record<string, unknown>;
    return {
      billNo: r.externalRef ? r.externalRef.split("|")[0] : null,
      date: indiaDateKey(r.date),
      customer: r.account?.name ?? (r.customerName || "(blank in sheet)"),
      amount: Number(r.orderValue),
      orderTaken: (fmsMeta.orderTaken as string) || null,
      status: r.cancelledAt ? "Cancelled / superseded — not counted" : "Counted",
      recordId: r.id,
    };
  });
  return { messageId, kind: ev.kind, columns: SALES_EVIDENCE_COLUMNS, rows, page, pageSize, total: ev.ids.length };
}

export async function getBillDetail(prisma: PrismaClient, companyId: string, billNo: string): Promise<BiBillDetailDTO> {
  return runReadOnly(prisma, async (tx) => {
    const [records, source] = await Promise.all([
      tx.salesRecord.findMany({
        where: { companyId, externalRef: { startsWith: `${billNo}|` } },
        orderBy: { date: "desc" },
        select: { id: true, date: true, customerName: true, orderValue: true, cancelledAt: true, metadata: true, accountId: true, account: { select: { name: true } } },
      }),
      salesSource(tx, companyId),
    ]);
    if (records.length === 0) throw new NotFoundError(`No sales record with Bill No. ${billNo}`);
    return {
      billNo,
      source,
      records: records.map((r) => {
        const m = ((r.metadata as { fms?: Record<string, unknown> } | null)?.fms ?? {}) as Record<string, unknown>;
        const s = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v));
        return {
          id: r.id,
          date: indiaDateKey(r.date),
          customerName: r.account?.name ?? r.customerName,
          accountId: r.accountId,
          orderValue: Number(r.orderValue),
          cancelled: r.cancelledAt !== null,
          orderTaken: s(m.orderTaken),
          dispatchedBy: s(m.dispatchedBy),
          dispatchedDate: s(m.dispatchedDate),
          productAndQty: s(m.productAndQty),
          sheetTimestamp: s(m.timestamp),
        };
      }),
    };
  });
}
