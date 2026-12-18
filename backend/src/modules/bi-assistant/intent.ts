/**
 * Rule-based intent detection for the business assistant. Pure and
 * unit-tested. The routing rules live in intent-rules.ts (ordered, first match
 * wins); each intent maps to exactly one entry in registry.ts. A question that
 * matches none is answered "not understood" — never guessed.
 */
import { matchIntent, questionSignals, type BiIntent } from "./intent-rules.js";

export { BI_INTENTS, type BiIntent } from "./intent-rules.js";

export interface DetectedIntent {
  intent: BiIntent | null;
  billNo: string | null;
  topN: number | null;
  /** "lapsed" window in days for lapsed_customers. */
  days: number | null;
  /** Words like "them", "this customer", "same" that point back to the previous answer. */
  refersBack: boolean;
  /** Mentions a salesperson explicitly ("by", "salesperson", "order taken"). */
  salespersonCue: boolean;
}

const has = (q: string, re: RegExp) => re.test(q);

export function detectIntent(question: string): DetectedIntent {
  const signals = questionSignals(question);
  const { q, billMatch, topMatch, salespersonCue } = signals;
  const daysMatch = q.match(/\b(\d{1,3})\s*(?:\+\s*)?days?\b/);
  const refersBack = has(q, /\b(them|they|their|this customer|that customer|same customer|same period|it|its|those)\b/) || has(q, /^\s*(and|what about|how about|same for|also)\b/);

  return {
    intent: matchIntent(signals),
    billNo: billMatch ? billMatch[1] : null,
    topN: topMatch ? Math.min(Math.max(Number(topMatch[1]), 1), 100) : null,
    days: daysMatch ? Math.min(Math.max(Number(daysMatch[1]), 1), 730) : null,
    refersBack,
    salespersonCue,
  };
}
