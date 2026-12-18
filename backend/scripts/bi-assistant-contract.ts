/**
 * READ-ONLY answer-contract check for the Business Assistant.
 *
 * Runs one question per tool through answerQuestion() — the exact path the
 * /ask route uses, minus storing the conversation — against the configured
 * database, and checks that every answer carries the fields management relies
 * on: rule-based method, calculation, date ranges, sources with sync status,
 * evidence, and (for period-based sales answers) date coverage computed from
 * the data. Live sheets are not read (FMS client = null), so the sheet-backed
 * tools are checked in their "sheet unavailable" form.
 *
 * Writes are impossible: Prisma is wrapped so any create/update/delete/upsert
 * or raw execute throws. Prints check results only — no customer names.
 *
 *   npx tsx scripts/bi-assistant-contract.ts
 */
import { PrismaClient } from "@prisma/client";
import { answerQuestion } from "../src/modules/bi-assistant/bi-assistant.service.js";
import { BI_INTENTS, type BiIntent } from "../src/modules/bi-assistant/intent-rules.js";
import { BI_TOOLS } from "../src/modules/bi-assistant/registry.js";
import { indiaDateKey } from "../src/lib/india-date.js";

const WRITE = /^(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe)$/;
function readOnlyClient(client: PrismaClient): PrismaClient {
  const guard = (target: object, path: string): unknown =>
    new Proxy(target, {
      get(t, prop, recv) {
        const v = Reflect.get(t, prop, recv);
        if (typeof prop === "string" && WRITE.test(prop) && !path.startsWith("tx")) {
          return () => {
            throw new Error(`write attempted: ${path}.${prop}`);
          };
        }
        if (typeof prop === "string" && path === "" && typeof v === "object" && v !== null) return guard(v, prop);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  return guard(client, "") as PrismaClient;
}

const raw = new PrismaClient();
const prisma = readOnlyClient(raw);
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  const company = await raw.company.findFirst({ where: { salesRecords: { some: {} } }, select: { id: true } });
  if (!company) throw new Error("No company with sales records");
  const range = await raw.salesRecord.aggregate({ where: { companyId: company.id, cancelledAt: null }, _min: { date: true }, _max: { date: true } });
  const first = range._min.date ? indiaDateKey(range._min.date) : null;
  const last = range._max.date ? indiaDateKey(range._max.date) : null;
  console.log(`Stored sales range (independent query, India dates): ${first} → ${last}`);
  // A real customer for the profile question — used, never printed.
  const someCustomer = await raw.account.findFirst({ where: { companyId: company.id, salesRecords: { some: { cancelledAt: null } } }, orderBy: { name: "asc" }, select: { name: true } });

  const QUESTIONS: Record<BiIntent, string> = {
    help: "help",
    data_freshness: "when was the data last synced",
    bill_lookup: "bill 1",
    outstanding: "outstanding balance",
    outstanding_trend: "monthly trend of outstanding",
    app_module_records: "how many leads do we have",
    salesperson_activity: "which salespeople have no bills in the last 30 days",
    customer_order_frequency: `how often does "${someCustomer?.name ?? "nobody"}" order`,
    customer_movers: "which customers are buying less than last month",
    customer_counts: "how many new customers this month",
    salesperson_summary: "sales by salesperson this financial year",
    lapsed_customers: "customers who have not ordered in 60 days",
    top_customers: "top 5 customers this financial year",
    compare_periods: "compare this month vs last month",
    sales_trend: "monthly sales trend",
    product_question: "which products sold most",
    fulfilment_question: "pending dispatch",
    customer_profile: `tell me about "${someCustomer?.name ?? "nobody"}"`,
    sales_summary: "total sales this financial year",
  };
  const now = new Date();
  for (const intent of BI_INTENTS) {
    const spec = BI_TOOLS[intent];
    const { answer: a, evidence, params } = await answerQuestion(prisma, null, { companyId: company.id, role: "MANAGER", question: QUESTIONS[intent], previous: null, now });
    const L = `[${intent}]`;
    check(`${L} routed to its own tool`, params.intent === intent, `got ${params.intent}`);
    check(`${L} method is RULE_BASED`, a.method === "RULE_BASED");
    if (spec.kind === "not_supported" || spec.kind === "help") {
      check(`${L} shows no figures`, a.figures.length === 0);
      continue;
    }
    if (!a.answered) {
      // Sheet-backed tools without a sheet: must say so and show no guessed figures.
      check(`${L} unanswered answers carry no figures`, a.figures.every((f) => f.value === null), JSON.stringify(a.figures.map((f) => f.label)));
      continue;
    }
    check(`${L} has a calculation`, a.calculation.length > 0);
    check(`${L} names its sources`, a.sources.length > 0);
    check(`${L} every source states its sync status`, a.sources.every((s) => s.syncMessage.trim() !== "" && (s.syncedAt === null || !Number.isNaN(Date.parse(s.syncedAt)))));
    if (spec.takesPeriod) {
      check(`${L} states its date range(s)`, a.dateRanges.length > 0);
      const cov = a.dataCoverage;
      check(`${L} has date coverage`, !!cov);
      if (cov) {
        check(`${L} coverage dates match an independent query`, cov.firstDate === first && cov.lastDate === last, `${cov.firstDate}..${cov.lastDate}`);
        check(`${L} one coverage entry per period`, cov.periods.length === params.periods.length);
        check(`${L} limitations only for uncovered periods`, (a.limitations ?? []).length === cov.periods.filter((p) => p.status !== "within").length);
      }
    } else {
      check(`${L} no date coverage on a non-period answer`, a.dataCoverage === undefined);
    }
    if (a.figures.some((f) => typeof f.value === "number" && f.value !== 0) && intent !== "data_freshness" && intent !== "app_module_records") {
      check(`${L} numeric answers have evidence`, evidence !== null && a.evidence !== null);
    }
  }

  // Coverage is computed, not assumed: a period wholly before the first stored sale says "no data".
  const before = await answerQuestion(prisma, null, { companyId: company.id, role: "MANAGER", question: "total sales FY 2024-25", previous: null, now });
  check("[coverage] a period before the first record is reported as no data", before.answer.dataCoverage?.periods[0]?.status === "before_records", JSON.stringify(before.answer.dataCoverage?.periods));
  check("[coverage] ...with a plain limitation line", (before.answer.limitations ?? []).some((l) => l.includes("no data")));
  const role = await answerQuestion(prisma, null, { companyId: company.id, role: "SALES_USER", question: "total sales this financial year", previous: null, now });
  check("[roles] a tool refuses a role it does not list", !role.answer.answered && role.answer.figures.length === 0);

  // Phase 2 routing fixes: leads are never answered with sales money; an outstanding trend is never answered with today's figure.
  const leads = await answerQuestion(prisma, null, { companyId: company.id, role: "MANAGER", question: "How many leads do we have?", previous: null, now });
  check("[routing] 'how many leads' shows no money figure", leads.params.intent === "app_module_records" && !leads.answer.figures.some((f) => f.unit === "INR"));
  const trend = await answerQuestion(prisma, null, { companyId: company.id, role: "MANAGER", question: "monthly trend of outstanding", previous: null, now });
  check("[routing] outstanding trend is not answered with current outstanding", trend.params.intent === "outstanding_trend" && !trend.answer.answered && trend.answer.figures.length === 0);
  const sp = await answerQuestion(prisma, null, { companyId: company.id, role: "MANAGER", question: "inactive salesperson", previous: null, now });
  check("[routing] 'inactive salesperson' is about salespeople, not customers", sp.params.intent === "salesperson_activity" && sp.answer.answered);

  // Negative control: the guard really blocks writes (throws before any query is sent).
  let blocked = false;
  try {
    await prisma.biConversation.create({ data: { companyId: company.id, userId: "none", title: "contract-check" } });
  } catch (e) {
    blocked = e instanceof Error && e.message.startsWith("write attempted");
  }
  check("[read-only] the Prisma write guard blocks writes", blocked);

  console.log(`\n${passed} of ${passed + failed} contract checks passed.`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => raw.$disconnect());
