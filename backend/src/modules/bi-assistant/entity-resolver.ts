/**
 * Finds customer (Account) and salesperson names inside a question. Only
 * names that exist in the data can ever be returned — nothing is guessed or
 * generated. When a phrase fits several customers the caller must ask the
 * user to choose.
 */

export interface NamedEntity {
  id: string;
  name: string;
}

export type EntityMatch<T extends NamedEntity> =
  | { status: "none" }
  | { status: "matched"; entity: T; matchedText: string }
  /** partial: the text is only the beginning of the name(s) — asked about, never picked, even with one candidate. */
  | { status: "ambiguous"; candidates: T[]; matchedText: string; partial?: boolean };

/**
 * Approved legal suffixes: the ONLY words by which a typed name may differ
 * (added, left out or swapped) and still be matched automatically ("Foo Pvt Ltd" = "Foo"). Every other
 * difference — a spelling change, a missing word, a missing leading "The" —
 * is asked about, never auto-matched. Initials such as the "S" in
 * "S K Trading" are never stripped.
 */
export const APPROVED_LEGAL_SUFFIXES: ReadonlySet<string> = new Set(["co", "company", "pvt", "ltd", "private", "limited", "llp", "inc"]);
const GENERIC_SUFFIXES = APPROVED_LEGAL_SUFFIXES;
/** Words that are never enough on their own to identify a customer. */
const STOP_WORDS = new Set([
  "sales", "sale", "customer", "customers", "bill", "bills", "order", "orders", "total", "this", "last", "month", "year", "fy", "for", "of",
  "the", "and", "in", "to", "from", "show", "me", "what", "how", "much", "many", "top", "best", "trading", "traders", "trade", "enterprises",
  "enterprise", "industries", "industrial", "hardware", "hardwares", "electricals", "electrical", "engineering", "tools", "steel", "steels",
  "agencies", "agency", "corporation", "stores", "store", "sons", "brothers", "india", "co", "company", "outstanding", "overdue", "trend",
  "compare", "with", "vs", "by", "salesperson", "payment", "payments", "due", "balance", "pending", "is", "are", "was", "were", "did", "do",
]);

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9ऀ-ॿ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function compact(ts: string[]): string {
  return ts.join("");
}

function withoutSuffixes(ts: string[]): string[] {
  const out = [...ts];
  while (out.length > 1 && GENERIC_SUFFIXES.has(out[out.length - 1])) out.pop();
  // Leading "M/s" (tokenised as "m s" or "ms") — the honorific, not part of the name. "The" is NOT stripped here.
  if (out.length > 2 && out[0] === "m" && out[1] === "s") out.splice(0, 2);
  else if (out.length > 1 && out[0] === "ms") out.shift();
  return out;
}

/** The name without a leading "The" — matched only as a partial name (confirmation required). */
function withoutArticle(ts: string[]): string[] | null {
  return ts.length > 1 && ts[0] === "the" ? ts.slice(1) : null;
}

export interface EntityIndex<T extends NamedEntity> {
  /** compact full name / compact name without approved suffixes → entities (automatic match allowed) */
  exact: Map<string, T[]>;
  /** compact name without a leading "The" → entities (confirmation required, never automatic) */
  articleFree: Map<string, T[]>;
  entities: { entity: T; tokens: string[]; core: string[] }[];
}

export function buildEntityIndex<T extends NamedEntity>(entities: T[]): EntityIndex<T> {
  const exact = new Map<string, T[]>();
  const articleFree = new Map<string, T[]>();
  const add = (map: Map<string, T[]>, key: string, e: T) => {
    if (key.length < 3) return;
    const list = map.get(key) ?? [];
    if (!list.some((x) => x.id === e.id)) list.push(e);
    map.set(key, list);
  };
  const list = entities.map((entity) => {
    const ts = tokens(entity.name);
    const core = withoutSuffixes(ts);
    add(exact, compact(ts), entity);
    add(exact, compact(core), entity);
    for (const v of [withoutArticle(ts), withoutArticle(core)]) if (v && v.length > 0) add(articleFree, compact(v), entity);
    return { entity, tokens: ts, core };
  });
  return { exact, articleFree, entities: list };
}

/**
 * Looks for the longest run of words in the question that spells a known
 * name (ignoring spaces, dots and "Co"/"Pvt Ltd" style suffixes). Falls back
 * to a prefix match ("example hard" → "Example Hardware Traders", at least
 * two words or six letters), which is returned as ambiguous/partial so the
 * user confirms it — a partial name is never selected automatically.
 */
export function findEntity<T extends NamedEntity>(question: string, index: EntityIndex<T>, maxWindow = 7): EntityMatch<T> {
  const quoted = question.match(/["“”]([^"“”]{3,})["“”]/);
  if (quoted) {
    // A quoted name that is spelled exactly like one record (case-insensitive) picks that record —
    // this is how a clarification choice between near-identical names resolves.
    const wanted = quoted[1].trim().toLowerCase();
    const exactName = index.entities.filter((e) => e.entity.name.trim().toLowerCase() === wanted);
    if (exactName.length === 1) return { status: "matched", entity: exactName[0].entity, matchedText: quoted[1].trim() };
  }
  const qt = tokens(quoted ? quoted[1] : question);

  for (let size = Math.min(maxWindow, qt.length); size >= 1; size--) {
    const hits = new Map<string, { entities: T[]; text: string }>();
    const articleHits = new Map<string, { entities: T[]; text: string }>();
    for (let i = 0; i + size <= qt.length; i++) {
      const window = qt.slice(i, i + size);
      if (size === 1 && (STOP_WORDS.has(window[0]) || window[0].length < 4)) continue;
      // Common words alone never identify a customer — unless they spell a full name of two or more words exactly.
      if (window.every((w) => STOP_WORDS.has(w)) && !(size >= 2 && index.entities.some((e) => compact(e.tokens) === compact(window)))) continue;
      // Automatic match: the words equal the name exactly, ignoring only spacing/punctuation and approved legal suffixes.
      const found = index.exact.get(compact(window)) ?? index.exact.get(compact(withoutSuffixes(window)));
      if (found) {
        hits.set(compact(window), { entities: found, text: window.join(" ") });
        continue;
      }
      const noThe = index.articleFree.get(compact(window)) ?? index.articleFree.get(compact(withoutSuffixes(window)));
      if (noThe) articleHits.set(compact(window), { entities: noThe, text: window.join(" ") });
    }
    if (hits.size === 0 && articleHits.size > 0) {
      // "Acme Works" typed for an account named "The Acme Works" is not a legal-suffix difference: confirm, never pick.
      const unique = new Map<string, T>();
      for (const h of articleHits.values()) for (const e of h.entities) unique.set(e.id, e);
      const first = [...articleHits.values()][0];
      const words = withoutSuffixes(tokens(first.text));
      const startsWith = (name: string[]) => name.length > words.length && words.every((w, i) => name[i] === w);
      for (const e of index.entities) {
        if (!unique.has(e.entity.id) && startsWith(withoutArticle(e.core) ?? e.core)) unique.set(e.entity.id, e.entity);
      }
      return { status: "ambiguous", candidates: [...unique.values()], matchedText: first.text, partial: true };
    }
    if (hits.size === 0) continue;
    const all = [...hits.values()];
    const unique = new Map<string, T>();
    for (const h of all) for (const e of h.entities) unique.set(e.id, e);
    if (unique.size === 1) {
      // A full name that is also the beginning of other customers' names ("Demo Traders" vs "Demo Traders Pune")
      // is not certain enough to pick silently.
      const only = [...unique.values()][0];
      // Compare with and without "The"/"M/s" and company-form words on both sides.
      const variants = [tokens(all[0].text), withoutSuffixes(tokens(all[0].text))];
      const startsWith = (name: string[], words: string[]) => name.length > words.length && words.every((w, i) => name[i] === w);
      const longer = index.entities.filter(
        (e) => e.entity.id !== only.id && variants.some((words) => startsWith(e.core, words) || startsWith(e.tokens, words)),
      );
      if (longer.length > 0) return { status: "ambiguous", candidates: [only, ...longer.map((e) => e.entity)], matchedText: all[0].text };
      return { status: "matched", entity: only, matchedText: all[0].text };
    }
    return { status: "ambiguous", candidates: [...unique.values()], matchedText: all[0].text };
  }

  // Prefix match: the question contains the first words of a name.
  let best: { size: number; candidates: Map<string, T>; text: string } | null = null;
  for (const { entity, core } of index.entities) {
    for (let size = Math.min(core.length - 1, maxWindow); size >= 1; size--) {
      const prefix = core.slice(0, size);
      if (prefix.every((w) => STOP_WORDS.has(w))) continue;
      if (size === 1 && compact(prefix).length < 6) continue;
      if (size < 2 && compact(prefix).length < 6) continue;
      const needle = ` ${prefix.join(" ")} `;
      if (!` ${qt.join(" ")} `.includes(needle)) continue;
      if (!best || size > best.size) best = { size, candidates: new Map([[entity.id, entity]]), text: prefix.join(" ") };
      else if (size === best.size && best.text === prefix.join(" ")) best.candidates.set(entity.id, entity);
      break;
    }
  }
  if (best) {
    const c = [...best.candidates.values()];
    // Only the start of a name was given: always confirm, never pick.
    return { status: "ambiguous", candidates: c, matchedText: best.text, partial: true };
  }
  return { status: "none" };
}

/** Words that are part of ordinary questions — never treated as a possibly misspelled customer name. */
const QUESTION_WORDS = new Set([
  ...STOP_WORDS,
  "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "today", "yesterday", "week", "weeks",
  "days", "day", "months", "quarter", "financial", "calendar", "between", "until", "till", "since", "monthly", "weekly", "daily",
  "growth", "compared", "comparison", "versus", "revenue", "turnover", "billing", "billed", "amount", "value", "number", "count",
  "average", "highest", "lowest", "biggest", "largest", "leading", "about", "tell", "give", "list", "please", "could", "would",
  "which", "who", "whose", "when", "where", "there", "their", "them", "they", "same", "previous", "current", "receivable",
  "receivables", "overdue", "outstanding", "collections", "orders", "ordered", "inactive", "lapsed", "dormant", "ytd", "mtd",
  "salesperson", "salesman", "executive", "taken", "profile", "details", "summary", "history", "information", "dispatch",
  "products", "product", "items", "quantity", "trend", "synced", "sync", "data", "last", "first", "latest", "all", "every",
]);

/** Levenshtein similarity in [0, 1] on two short strings. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

/**
 * Possible spellings of a customer name that did not match exactly — for a
 * "Did you mean …?" clarification only; never used to pick a customer.
 */
export function suggestEntities<T extends NamedEntity>(question: string, index: EntityIndex<T>, minScore = 0.8, limit = 6): { mention: string; candidates: T[] } | null {
  const quoted = question.match(/["“”]([^"“”]{3,})["“”]/);
  const qt = tokens(quoted ? quoted[1] : question);
  let best: { mention: string; scored: Map<string, { entity: T; score: number }> ; top: number } | null = null;
  for (let size = Math.min(5, qt.length); size >= 1; size--) {
    for (let i = 0; i + size <= qt.length; i++) {
      const window = qt.slice(i, i + size);
      if (window.every((w) => QUESTION_WORDS.has(w) || /^\d+$/.test(w))) continue;
      const text = compact(window);
      if (text.length < 6) continue;
      const scored = new Map<string, { entity: T; score: number }>();
      for (const { entity, tokens: ts, core } of index.entities) {
        const targets = [compact(ts), compact(core)];
        if (core.length > size && size >= 2) targets.push(compact(core.slice(0, size)));
        const score = Math.max(...targets.map((t) => similarity(text, t)));
        if (score >= minScore) scored.set(entity.id, { entity, score });
      }
      if (scored.size === 0) continue;
      const top = Math.max(...[...scored.values()].map((x) => x.score));
      if (!best || top > best.top || (top === best.top && window.length > tokens(best.mention).length)) best = { mention: window.join(" "), scored, top };
    }
  }
  if (!best) return null;
  const candidates = [...best.scored.values()].sort((x, y) => y.score - x.score || x.entity.name.localeCompare(y.entity.name)).slice(0, limit).map((x) => x.entity);
  return { mention: best.mention, candidates };
}
