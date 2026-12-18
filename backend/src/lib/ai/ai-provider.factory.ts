import { env } from "../../config/env.js";
import type { AIProvider } from "./ai-provider.interface.js";
import { MockAIProvider } from "./providers/mock.provider.js";
import { OpenAIProvider } from "./providers/openai.provider.js";
import { AnthropicProvider } from "./providers/anthropic.provider.js";
import { UnavailableAIProvider } from "./providers/unavailable.provider.js";
import { withDataIntegrityRules } from "./data-integrity-rules.js";
import { EXTERNAL_AI_NOT_APPROVED_REASON } from "./external-ai-approval.js";

export { EXTERNAL_AI_NOT_APPROVED_REASON };

const isTestRun = (): boolean => env.NODE_ENV === "test" || process.env.VITEST === "true";

export interface AIConfiguration {
  /** True only when a real model (OpenAI or Anthropic) will be called. */
  configured: boolean;
  provider: "openai" | "anthropic" | null;
  /** Why AI is unavailable, in plain words; null when configured. */
  reason: string | null;
  /** True when an external provider and key are set but sending business data to it is not approved. */
  blockedPendingApproval: boolean;
}


export interface AISettings {
  AI_PROVIDER: "openai" | "anthropic" | "mock";
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  EXTERNAL_AI_DATA_APPROVED: boolean;
}

/**
 * Decides whether a real model may be used. All three must hold: a provider
 * is chosen, its key is set, and EXTERNAL_AI_DATA_APPROVED is exactly true.
 * A provider + key without approval is reported as blocked — never configured.
 */
export function resolveAIConfiguration(s: AISettings): AIConfiguration {
  if (s.AI_PROVIDER === "openai" || s.AI_PROVIDER === "anthropic") {
    const key = s.AI_PROVIDER === "openai" ? s.OPENAI_API_KEY : s.ANTHROPIC_API_KEY;
    const keyName = s.AI_PROVIDER === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    if (s.EXTERNAL_AI_DATA_APPROVED !== true) {
      return { configured: false, provider: null, reason: EXTERNAL_AI_NOT_APPROVED_REASON, blockedPendingApproval: Boolean(key) };
    }
    return key
      ? { configured: true, provider: s.AI_PROVIDER, reason: null, blockedPendingApproval: false }
      : { configured: false, provider: null, reason: `AI_PROVIDER is ${s.AI_PROVIDER} but ${keyName} is not set`, blockedPendingApproval: false };
  }
  return { configured: false, provider: null, reason: "no AI provider is configured (AI_PROVIDER is mock)", blockedPendingApproval: false };
}

export function getAIConfiguration(): AIConfiguration {
  return resolveAIConfiguration({
    AI_PROVIDER: env.AI_PROVIDER,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    EXTERNAL_AI_DATA_APPROVED: env.EXTERNAL_AI_DATA_APPROVED === true,
  });
}

/**
 * The AI provider for the running app. Unless a real model is configured
 * AND external data sharing is explicitly approved, every AI feature falls
 * back to its labelled rule-based output: the canned MockAIProvider is only
 * ever used inside automated tests, never in the app, so no canned text can
 * be shown or stored as an AI answer.
 */
export function createAIProvider(): AIProvider {
  const config = getAIConfiguration();
  // Real models always receive the data-integrity rules (data-integrity-rules.ts).
  if (config.configured && config.provider === "openai") return withDataIntegrityRules(new OpenAIProvider(env.OPENAI_API_KEY!));
  if (config.configured && config.provider === "anthropic") return withDataIntegrityRules(new AnthropicProvider(env.ANTHROPIC_API_KEY!));
  if (env.AI_PROVIDER === "mock" && isTestRun()) return new MockAIProvider();
  return new UnavailableAIProvider(config.reason ?? "not configured");
}
