/**
 * The business assistant's tool registry: one entry per intent. Everything the
 * service needs to know about a tool lives here — whether it takes a period or
 * a customer, which live sheets must be read before the read-only transaction
 * opens, which roles may use it, where its figures come from, and the function
 * that calculates the answer.
 *
 * Routing (which intent a question has) is decided separately and in a fixed
 * order by intent-rules.ts; this file only says what each intent does.
 */
import type { Role } from "@ai-sales/shared";
import type { FetchFmsDataParams } from "../fms/fms.client.js";
import { CUSTOMER_CODE_FETCH_LIMIT, CUSTOMER_CODE_SHEET_NAME, OVERDUE_FETCH_LIMIT, OVERDUE_SHEET_NAME } from "../opportunities/overdue.service.js";
import { BI_INTENTS, type BiIntent } from "./intent-rules.js";
import type { Period } from "./period.js";
import {
  billLookup,
  comparablePrevious,
  comparePeriods,
  customerProfile,
  dataFreshness,
  lapsedCustomers,
  outstanding,
  salespersonSummary,
  salesSummary,
  salesTrend,
  topCustomers,
  type ToolContext,
  type ToolResult,
} from "./tools.js";
import { customerCounts, customerMovers, customerOrderFrequency, moduleRecords, moduleTopic, moverDirection, salespersonActivity } from "./tools-insights.js";

/** What is stored with each message and carried into follow-up questions. */
export interface StoredParams {
  intent: BiIntent | "unanswered";
  periods: Period[];
  customer: { id: string; name: string } | null;
  salesperson: string | null;
}

/** A question that has been interpreted and is ready to answer. */
export interface ReadyQuestion {
  kind: "ready";
  params: StoredParams;
  periodAssumed: boolean;
  notes: string[];
  topN: number;
  days: number;
  billNo: string | null;
  explicitPeriods: number;
  /** The question as asked (some tools read a direction or topic from its wording). */
  question: string;
}

/** Where a tool's figures come from. */
export type BiDataSource = "sales_database" | "account_process_sheet" | "sync_state" | "app_records" | "none";

interface BaseSpec {
  intent: BiIntent;
  /** Takes a date range; when none is named, the previous question's or the default period is used. */
  takesPeriod: boolean;
  /** A customer named in (or carried into) the question filters this tool. */
  takesCustomer: boolean;
  /** Can't be answered without exactly one customer: the assistant asks which one instead. */
  requiresCustomer?: boolean;
  /** Roles that may ask this. The route itself is ADMIN/MANAGER only. */
  roles: readonly Role[];
  sources: readonly BiDataSource[];
}

export type BiToolSpec =
  | (BaseSpec & {
      kind: "tool";
      /** Live sheet reads made BEFORE the read-only transaction opens (never inside it). */
      sheets: readonly FetchFmsDataParams[];
      run(ctx: ToolContext, question: ReadyQuestion): Promise<ToolResult | null>;
    })
  | (BaseSpec & { kind: "help" })
  | (BaseSpec & {
      kind: "not_supported";
      /** Shown verbatim: why this can't be answered from verified data yet. */
      reason: string;
    });

const MANAGEMENT: readonly Role[] = ["ADMIN", "MANAGER"];
const OVERDUE_SHEET = { sheet: OVERDUE_SHEET_NAME, limit: OVERDUE_FETCH_LIMIT } as const;
const CUSTOMER_CODE_SHEET = { sheet: CUSTOMER_CODE_SHEET_NAME, limit: CUSTOMER_CODE_FETCH_LIMIT } as const;

const filters = (q: ReadyQuestion) => ({
  accountId: q.params.customer?.id ?? null,
  accountName: q.params.customer?.name ?? null,
  salesperson: q.params.salesperson,
});

export const BI_TOOLS: { readonly [K in BiIntent]: BiToolSpec & { intent: K } } = {
  help: { intent: "help", kind: "help", takesPeriod: false, takesCustomer: false, roles: MANAGEMENT, sources: ["none"] },
  data_freshness: {
    intent: "data_freshness",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sync_state"],
    sheets: [],
    run: (ctx) => dataFreshness(ctx),
  },
  bill_lookup: {
    intent: "bill_lookup",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database", "account_process_sheet"],
    sheets: [OVERDUE_SHEET],
    run: async (ctx, q) => (q.billNo ? billLookup(ctx, q.billNo) : null),
  },
  outstanding_trend: {
    intent: "outstanding_trend",
    kind: "not_supported",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["none"],
    reason:
      "A trend of outstanding balances can't be calculated from verified data. The Account_Process sheet holds only each bill's current position (Bill Amount, Payment Received, Balance Due now, and the latest payment date); it keeps no record of past balances, so earlier month-end outstanding would have to be guessed. Ask \"outstanding and overdue balances\" for today's position, or \"monthly sales trend\" for billing by month.",
  },
  outstanding: {
    intent: "outstanding",
    kind: "tool",
    // "As of today" unless a period is named.
    takesPeriod: false,
    takesCustomer: true,
    roles: MANAGEMENT,
    sources: ["account_process_sheet", "sales_database"],
    sheets: [OVERDUE_SHEET, CUSTOMER_CODE_SHEET],
    run: (ctx, q) => outstanding(ctx, q.params.customer, q.explicitPeriods > 0 ? q.params.periods[0] : null),
  },
  app_module_records: {
    intent: "app_module_records",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["app_records"],
    sheets: [],
    run: (ctx, q) => moduleRecords(ctx, moduleTopic(q.question)),
  },
  salesperson_activity: {
    intent: "salesperson_activity",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => salespersonActivity(ctx, q.days),
  },
  salesperson_summary: {
    intent: "salesperson_summary",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => salespersonSummary(ctx, q.params.periods[0], { salesperson: q.params.salesperson }),
  },
  lapsed_customers: {
    intent: "lapsed_customers",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => lapsedCustomers(ctx, q.days),
  },
  customer_order_frequency: {
    intent: "customer_order_frequency",
    kind: "tool",
    takesPeriod: false,
    takesCustomer: true,
    requiresCustomer: true,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => customerOrderFrequency(ctx, q.params.customer!),
  },
  customer_movers: {
    intent: "customer_movers",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => {
      const p = q.params.periods[0];
      const previous = q.params.periods[1] ?? comparablePrevious(p);
      if (!q.params.periods[1]) q.params.periods = [p, previous];
      const [a, b] = p.from >= previous.from ? [p, previous] : [previous, p];
      return customerMovers(ctx, a, b, q.topN, { salesperson: q.params.salesperson }, moverDirection(q.question));
    },
  },
  customer_counts: {
    intent: "customer_counts",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => customerCounts(ctx, q.params.periods[0], { salesperson: q.params.salesperson }),
  },
  top_customers: {
    intent: "top_customers",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => topCustomers(ctx, q.params.periods[0], q.topN, { salesperson: q.params.salesperson }),
  },
  compare_periods: {
    intent: "compare_periods",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: true,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => {
      const p = q.params.periods[0];
      const previous = q.params.periods[1] ?? comparablePrevious(p);
      // Stored with the message so a follow-up carries both periods.
      if (!q.params.periods[1]) q.params.periods = [p, previous];
      // Questions name periods in either order; show the later one as "A".
      const [a, b] = p.from >= previous.from ? [p, previous] : [previous, p];
      return comparePeriods(ctx, a, b, filters(q));
    },
  },
  sales_trend: {
    intent: "sales_trend",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: true,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => salesTrend(ctx, q.params.periods[0], filters(q)),
  },
  product_question: {
    intent: "product_question",
    kind: "not_supported",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["none"],
    reason:
      "Product-level questions can't be answered reliably yet: products and quantities are typed as free text in the FMS Response sheet's \"Product & Qty\" column (e.g. several items in one cell), so they cannot be added up without guessing. Ask about a single bill (\"bill 1234\") to see its product text.",
  },
  fulfilment_question: {
    intent: "fulfilment_question",
    kind: "not_supported",
    takesPeriod: false,
    takesCustomer: false,
    roles: MANAGEMENT,
    sources: ["none"],
    reason: "Step-by-step fulfilment questions aren't answered here yet. The Order Fulfilment page shows each bill's FMS steps; for one bill's dispatch details, ask \"bill 1234\".",
  },
  customer_profile: {
    intent: "customer_profile",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: true,
    requiresCustomer: true,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => customerProfile(ctx, q.params.customer!, q.params.periods[0]),
  },
  sales_summary: {
    intent: "sales_summary",
    kind: "tool",
    takesPeriod: true,
    takesCustomer: true,
    roles: MANAGEMENT,
    sources: ["sales_database"],
    sheets: [],
    run: (ctx, q) => salesSummary(ctx, q.params.periods[0], filters(q)),
  },
};

export function toolFor(intent: BiIntent): BiToolSpec {
  return BI_TOOLS[intent];
}

/** Intents whose answer does not take a date range. */
export const NO_PERIOD_INTENTS: ReadonlySet<BiIntent> = new Set(BI_INTENTS.filter((i) => !BI_TOOLS[i].takesPeriod));

/** Intents a customer named in (or carried into) the question applies to. */
export const CUSTOMER_INTENTS: ReadonlySet<BiIntent> = new Set(BI_INTENTS.filter((i) => BI_TOOLS[i].takesCustomer));

/** Intents that need exactly one customer; without one the assistant asks which. */
export const CUSTOMER_REQUIRED_INTENTS: ReadonlySet<BiIntent> = new Set(BI_INTENTS.filter((i) => BI_TOOLS[i].requiresCustomer === true));

/** Live sheet reads per intent, made before the read-only transaction opens. */
export const SHEETS_FOR_INTENT: Readonly<Record<string, readonly FetchFmsDataParams[]>> = Object.fromEntries(
  BI_INTENTS.flatMap((i) => {
    const spec = BI_TOOLS[i];
    return spec.kind === "tool" && spec.sheets.length > 0 ? [[i, spec.sheets] as const] : [];
  }),
);
