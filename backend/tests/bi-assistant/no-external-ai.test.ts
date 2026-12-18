import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The Business Assistant answers only from database records and the read-only
 * FMS sheet. This walks every module it can load — directly or through any
 * chain of imports — and fails if any of them can reach an AI provider or an
 * AI vendor's API, so it can never send business data to an external model,
 * whatever EXTERNAL_AI_DATA_APPROVED or AI_PROVIDER say.
 */
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
const ENTRY_DIR = join(SRC, "modules/bi-assistant");
/** Code that can construct a provider or send a request. (Type-only interfaces and pure prompt-text builders cannot.) */
const AI_RUNTIME = [join(SRC, "lib/ai/ai-provider.factory.ts"), join(SRC, "lib/ai/external-ai-approval.ts"), join(SRC, "lib/ai/providers")];

function localImports(file: string): string[] {
  const code = readFileSync(file, "utf8");
  // `import type` / `export type` are erased at compile time and load nothing.
  const specs = [...code.matchAll(/(?:import|export)\s(?!type\s)[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]);
  return specs
    .filter((s) => s.startsWith("."))
    .map((s) => resolve(dirname(file), s.replace(/\.js$/, ".ts")))
    .filter((p) => existsSync(p));
}

function reachableFrom(entries: string[]): Map<string, string[]> {
  const chain = new Map<string, string[]>(entries.map((e) => [e, [e]]));
  const queue = [...entries];
  while (queue.length) {
    const file = queue.shift()!;
    for (const dep of localImports(file)) {
      if (chain.has(dep)) continue;
      chain.set(dep, [...chain.get(file)!, dep]);
      queue.push(dep);
    }
  }
  return chain;
}

const entries = readdirSync(ENTRY_DIR).filter((f) => f.endsWith(".ts")).map((f) => join(ENTRY_DIR, f));
const graph = reachableFrom(entries);
const rel = (p: string) => p.slice(SRC.length + 1).replace(/\\/g, "/");

describe("the Business Assistant never calls an external AI", () => {
  it("covers its whole import graph (sanity: the walk reaches FMS and overdue code)", () => {
    expect(entries.length).toBeGreaterThan(5);
    const files = [...graph.keys()].map(rel);
    expect(files).toContain("modules/fms/fms-auto-sync.ts");
    expect(files).toContain("modules/opportunities/overdue.service.ts");
  });

  it("negative control: the same walk does detect a module that uses AI", () => {
    const aiUser = reachableFrom([join(SRC, "modules/opportunities/opportunities.controller.ts")]);
    expect([...aiUser.keys()].some((f) => AI_RUNTIME.some((p) => f.startsWith(p)))).toBe(true);
  });

  it("no module it can load imports the AI provider factory, a provider or the approval gate", () => {
    const offending = [...graph.entries()].filter(([file]) => AI_RUNTIME.some((p) => file.startsWith(p))).map(([, chain]) => chain.map(rel).join(" → "));
    expect(offending).toEqual([]);
  });

  it("no module it can load names an AI vendor API, SDK or provider factory", () => {
    const pattern = /api\.anthropic\.com|api\.openai\.com|@anthropic-ai\/sdk|from\s+["']openai["']|createAIProvider|AnthropicProvider|OpenAIProvider|ANTHROPIC_API_KEY|OPENAI_API_KEY/;
    // config/env.ts only declares the variables (it reads them; it sends nothing).
    const offending = [...graph.keys()].filter((f) => !f.endsWith(join("config", "env.ts"))).filter((f) => pattern.test(readFileSync(f, "utf8"))).map(rel);
    expect(offending).toEqual([]);
  });
});
