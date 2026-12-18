import { afterEach, describe, expect, it, vi } from "vitest";

const fakeEnv: Record<string, unknown> = { NODE_ENV: "development", AI_PROVIDER: "mock" };
vi.mock("../../src/config/env.js", () => ({ env: fakeEnv }));

const { createAIProvider, getAIConfiguration, resolveAIConfiguration, EXTERNAL_AI_NOT_APPROVED_REASON } = await import("../../src/lib/ai/ai-provider.factory.js");
const { AnthropicProvider } = await import("../../src/lib/ai/providers/anthropic.provider.js");
const { OpenAIProvider } = await import("../../src/lib/ai/providers/openai.provider.js");
const { AIUnavailableError } = await import("../../src/lib/ai/providers/unavailable.provider.js");
const { DATA_INTEGRITY_RULES, withDataIntegrityRules } = await import("../../src/lib/ai/data-integrity-rules.js");

function setEnv(values: Record<string, unknown>) {
  for (const k of Object.keys(fakeEnv)) delete fakeEnv[k];
  Object.assign(fakeEnv, { NODE_ENV: "development" }, values);
}

describe("createAIProvider outside tests", () => {
  const vitest = process.env.VITEST;
  afterEach(() => {
    process.env.VITEST = vitest;
  });

  it.each([
    [{ AI_PROVIDER: "mock" }, "AI_PROVIDER is mock"],
    [{ AI_PROVIDER: "anthropic", EXTERNAL_AI_DATA_APPROVED: true }, "ANTHROPIC_API_KEY is not set"],
    [{ AI_PROVIDER: "openai", EXTERNAL_AI_DATA_APPROVED: true }, "OPENAI_API_KEY is not set"],
  ])("never returns canned text when no real model is configured (%j)", async (values, reason) => {
    setEnv(values);
    delete process.env.VITEST; // behave like the running app
    const provider = createAIProvider();
    expect(provider.name).toBe("none");
    await expect(provider.generateCompletion("anything")).rejects.toBeInstanceOf(AIUnavailableError);
    expect(getAIConfiguration()).toMatchObject({ configured: false, provider: null, reason: expect.stringContaining(reason) });
  });

  it("reports a configured provider only when its key is set AND external data sharing is approved", () => {
    setEnv({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", EXTERNAL_AI_DATA_APPROVED: true });
    expect(getAIConfiguration()).toEqual({ configured: true, provider: "anthropic", reason: null, blockedPendingApproval: false });
    expect(createAIProvider().name).toBe("anthropic");
  });
});

describe("external AI data approval gate", () => {
  const vitest = process.env.VITEST;
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  afterEach(() => {
    process.env.VITEST = vitest;
    fetchSpy.mockReset();
  });

  // Every provider × key present/absent × approval true/false/unset.
  const providers = ["mock", "openai", "anthropic"] as const;
  const keyStates = [true, false] as const;
  const approvals = [true, false, undefined] as const;
  const cases = providers.flatMap((p) => keyStates.flatMap((k) => approvals.map((a) => [p, k, a] as const)));

  it.each(cases)("AI_PROVIDER=%s, key set=%s, EXTERNAL_AI_DATA_APPROVED=%s", async (provider, keySet, approved) => {
    setEnv({
      AI_PROVIDER: provider,
      ...(keySet ? { OPENAI_API_KEY: "sk-test-openai", ANTHROPIC_API_KEY: "sk-test-anthropic" } : {}),
      ...(approved === undefined ? {} : { EXTERNAL_AI_DATA_APPROVED: approved }),
    });
    delete process.env.VITEST; // behave like the running app
    const config = getAIConfiguration();
    const ai = createAIProvider();
    const shouldConnect = provider !== "mock" && keySet && approved === true;

    if (shouldConnect) {
      expect(config).toEqual({ configured: true, provider, reason: null, blockedPendingApproval: false });
      expect(ai.name).toBe(provider);
      return;
    }
    expect(config.configured).toBe(false);
    expect(config.provider).toBeNull();
    expect(ai.name).toBe("none");
    await expect(ai.generateCompletion("customer data")).rejects.toBeInstanceOf(AIUnavailableError);
    expect(fetchSpy).not.toHaveBeenCalled();
    if (provider !== "mock" && approved !== true) {
      expect(config.reason).toBe(EXTERNAL_AI_NOT_APPROVED_REASON);
      expect(config.blockedPendingApproval).toBe(keySet);
    }
  });

  it("treats anything but a real boolean true as not approved", () => {
    for (const v of ["true", "TRUE", 1, "yes", null]) {
      expect(resolveAIConfiguration({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", EXTERNAL_AI_DATA_APPROVED: v as unknown as boolean }).configured).toBe(false);
    }
  });

  it.each([
    ["anthropic", AnthropicProvider],
    ["openai", OpenAIProvider],
  ] as const)("a %s provider constructed directly still refuses to send without approval (no network call)", async (_name, Provider) => {
    setEnv({ EXTERNAL_AI_DATA_APPROVED: false });
    await expect(new Provider("sk-test").generateCompletion("Customer A owes 100")).rejects.toBeInstanceOf(AIUnavailableError);
    setEnv({});
    await expect(new Provider("sk-test").generateCompletion("Customer A owes 100")).rejects.toBeInstanceOf(AIUnavailableError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with approval, the provider proceeds to its network request", async () => {
    setEnv({ EXTERNAL_AI_DATA_APPROVED: true });
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 }));
    await new AnthropicProvider("sk-test").generateCompletion("hello");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("withDataIntegrityRules", () => {
  it("prepends the data-integrity rules to every prompt", async () => {
    const seen: string[] = [];
    const wrapped = withDataIntegrityRules({ name: "x", generateCompletion: async (p) => (seen.push(p), { content: "ok" }) });
    await wrapped.generateCompletion("PROMPT BODY");
    expect(seen[0].startsWith(DATA_INTEGRITY_RULES[0])).toBe(true);
    expect(seen[0]).toContain("Never generate or guess customer names");
    expect(seen[0]).toContain("say clearly that the information is not available");
    expect(seen[0].endsWith("PROMPT BODY")).toBe(true);
  });
});
