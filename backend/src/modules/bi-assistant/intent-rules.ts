/**
 * Ordered routing rules for the business assistant. Pure, no I/O.
 *
 * The FIRST rule that matches decides the intent — order is priority, exactly
 * as the original if/else chain in intent.ts. A question that matches no rule
 * gets no intent and is answered "not understood" (or continues the previous
 * question) — never guessed. Golden tests (tests/bi-assistant/golden-questions.ts)
 * pin the routing of 160+ questions so reordering or editing a rule can't
 * silently change which tool answers.
 */

export const BI_INTENTS = [
  "help",
  "data_freshness",
  "bill_lookup",
  "outstanding_trend",
  "outstanding",
  "app_module_records",
  "salesperson_activity",
  "salesperson_summary",
  "lapsed_customers",
  "customer_order_frequency",
  "customer_movers",
  "customer_counts",
  "top_customers",
  "compare_periods",
  "sales_trend",
  "product_question",
  "fulfilment_question",
  "customer_profile",
  "sales_summary",
] as const;
export type BiIntent = (typeof BI_INTENTS)[number];

/** Signals extracted once from the normalised question and shared by the rules. */
export interface QuestionSignals {
  /** Lower-cased, apostrophes normalised, whitespace collapsed, padded with one space each side. */
  q: string;
  billMatch: RegExpMatchArray | null;
  topMatch: RegExpMatchArray | null;
  salespersonCue: boolean;
}

export interface IntentRule {
  intent: BiIntent;
  matches(s: QuestionSignals): boolean;
}

const has = (q: string, re: RegExp) => re.test(q);

const OUTSTANDING_WORDS = /\b(outstanding|overdue|balance due|receivables?|dues|pending payments?|unpaid|collections?|payment (status|received|pending)|owes?|owing)\b/;
const TREND_WORDS = /\b(trend|month ?wise|monthly|by month|per month|each month|over time|week ?wise|weekly|history|historical|month[- ]end)\b/;
const LAPSED_WORDS = /\b(not ordered|stopped ordering|inactive|lapsed|no orders? (since|in|for)|haven't ordered|have not ordered|dormant|lost customers?)\b/;
const CUSTOMER_WORDS = /\b(customers?|buyers?|accounts?|parties|party|clients?)\b/;
/** Lead, follow-up, advertising and distributor records are the app's own modules — never sales bills. */
const MODULE_WORDS = /\b(leads?(?! ?times?)|prospects?|enquir(y|ies)|inquir(y|ies)|lead scores?|follow[- ]?ups?|campaigns?|ads|advert\w*|ad spend|marketing spend|distributors?|target (states?|markets?))\b/;

export function normaliseQuestion(question: string): string {
  return ` ${question.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ")} `;
}

export function questionSignals(question: string): QuestionSignals {
  const q = normaliseQuestion(question);
  return {
    q,
    billMatch: q.match(/\b(?:bill|invoice|inv)\s*(?:no\.?|number|#)?\s*[:#]?\s*(\d{1,7})\b/),
    topMatch: q.match(/\btop\s+(\d{1,3})\b/) ?? q.match(/\b(\d{1,3})\s+(?:top|best|biggest|largest)\b/),
    salespersonCue: has(q, /\b(sales ?person|sales ?people|salesm[ae]n|sales ?reps?|sales team|sales executives?|order taken|taken by|executives?|by person|per person|team members?|staff)\b/),
  };
}

/** In priority order. Do not reorder without updating the golden baseline deliberately. */
export const INTENT_RULES: readonly IntentRule[] = [
  { intent: "help", matches: ({ q }) => has(q, /^\s*(help|hi|hello|what can you (do|answer)|how do i use|examples?)\b/) },
  {
    intent: "data_freshness",
    matches: ({ q }) => has(q, /\b(last sync|synced|sync time|data (fresh|updated|current)|how (fresh|current|up to date)|when was (the )?data|freshness)\b/),
  },
  { intent: "bill_lookup", matches: ({ billMatch }) => billMatch !== null },
  // Phase 2: a trend of outstanding must not be answered with today's outstanding.
  { intent: "outstanding_trend", matches: ({ q }) => has(q, OUTSTANDING_WORDS) && has(q, TREND_WORDS) },
  { intent: "outstanding", matches: ({ q }) => has(q, OUTSTANDING_WORDS) },
  // Phase 2: "how many leads" was answered with sales figures; leads are separate records.
  { intent: "app_module_records", matches: ({ q }) => has(q, MODULE_WORDS) },
  // Phase 2: an inactive SALESPERSON is not a lapsed customer.
  {
    intent: "salesperson_activity",
    matches: ({ q, salespersonCue }) => salespersonCue && (has(q, LAPSED_WORDS) || has(q, /\b(not active|no (bills?|sales)|haven't (billed|sold)|has not (billed|sold)|idle|last (bill|sale)|latest (bill|sale))\b/)),
  },
  // Phase 2: "top salesperson" now ranks salespeople; "top customers by salesperson X" still lists customers.
  { intent: "salesperson_summary", matches: ({ q, salespersonCue }) => salespersonCue && !(has(q, /\btop\b/) && has(q, CUSTOMER_WORDS)) },
  { intent: "lapsed_customers", matches: ({ q }) => has(q, LAPSED_WORDS) },
  {
    intent: "customer_order_frequency",
    matches: ({ q }) => has(q, /\b(how often|how frequently|order(ing)? frequency|frequency of (orders?|ordering|buying|purchases?)|order(ing)? (pattern|gaps?|intervals?|cycle)|(gap|days|time) between (orders|bills)|reorder\w*)\b/),
  },
  {
    intent: "customer_movers",
    matches: ({ q }) =>
      has(q, CUSTOMER_WORDS) &&
      has(q, /\b(declin\w*|dropp?(ed|ing)?|fell|falling|grow(ing|n|th)?|grew|increas\w*|decreas\w*|reduc\w*|(bought|buying|ordering|ordered|purchas\w*) (less|more)|gainers?|losers?|rising|rose)\b/),
  },
  {
    intent: "customer_counts",
    matches: ({ q }) =>
      has(q, /\b(how many|number of|count of|no\.? of|total) (active |new |returning |repeat |unique |distinct |billed )?(customers?|buyers?|parties|clients?)\b/) ||
      has(q, /\b(new|returning|repeat|first[- ]time|active) (customers?|buyers?|parties|clients?)\b/) ||
      has(q, /\bcustomer (count|base)\b/),
  },
  {
    intent: "top_customers",
    matches: ({ q, topMatch }) =>
      topMatch !== null ||
      has(q, /\b(top|best|biggest|largest|highest|leading|major) (customers?|buyers?|accounts?|parties)\b/) ||
      has(q, /\bwhich customers?\b.*\b(most|highest|largest)\b/),
  },
  { intent: "compare_periods", matches: ({ q }) => has(q, /\b(compare|comparison|compared|vs\.?|versus|growth|grew|increase|decrease|decline|change) /) },
  { intent: "sales_trend", matches: ({ q }) => has(q, /\b(trend|month ?wise|monthly|by month|per month|each month|over time|week ?wise|weekly)\b/) },
  { intent: "product_question", matches: ({ q }) => has(q, /\b(products?|items?|sku|quantity|qty|which goods)\b/) },
  { intent: "fulfilment_question", matches: ({ q }) => has(q, /\b(dispatch(ed)?|fulfil+ment|delivery|delivered|shipping|shipped|pending orders?)\b/) },
  {
    intent: "customer_profile",
    matches: ({ q }) => has(q, /\b(profile|details? (of|for|about)|summary of|history of|tell me about|show me about|info(rmation)? (on|about))\b/),
  },
  {
    intent: "sales_summary",
    matches: ({ q }) => has(q, /\b(sales|sale|sold|revenue|turnover|business|billing|billed|orders?|bills|amount|total|how much|how many|value)\b/),
  },
];

export function matchIntent(s: QuestionSignals): BiIntent | null {
  return INTENT_RULES.find((r) => r.matches(s))?.intent ?? null;
}
