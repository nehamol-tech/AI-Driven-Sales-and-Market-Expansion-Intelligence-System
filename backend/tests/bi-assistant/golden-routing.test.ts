import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectIntent } from "../../src/modules/bi-assistant/intent.js";
import { BI_INTENTS, INTENT_RULES } from "../../src/modules/bi-assistant/intent-rules.js";
import { GOLDEN_QUESTIONS } from "./golden-questions.js";

/** Captured from the pre-registry implementation: tool selection must not change. */
const baseline: Array<{ q: string } & ReturnType<typeof detectIntent>> = JSON.parse(
  readFileSync(new URL("./__fixtures__/intent-baseline.json", import.meta.url), "utf8"),
);

describe("golden routing: every question routes exactly as before the registry refactor", () => {
  it("the baseline covers every golden question, in order", () => {
    expect(baseline.map((b) => b.q)).toEqual([...GOLDEN_QUESTIONS]);
    expect(baseline.length).toBeGreaterThanOrEqual(150);
  });

  it.each(baseline.map((b) => [b.q, b] as const))("%j", (q, expected) => {
    const { q: _q, ...want } = expected;
    expect(detectIntent(q)).toEqual(want);
  });

  it("every intent is reachable by at least one golden question", () => {
    const seen = new Set(baseline.map((b) => b.intent));
    for (const intent of BI_INTENTS) expect(seen.has(intent)).toBe(true);
  });

  it("there is exactly one routing rule per intent", () => {
    expect(INTENT_RULES.map((r) => r.intent).sort()).toEqual([...BI_INTENTS].sort());
  });
});
