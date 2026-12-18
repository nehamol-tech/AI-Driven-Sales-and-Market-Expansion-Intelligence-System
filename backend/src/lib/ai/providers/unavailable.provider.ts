import type { AIProvider, AIProviderCompletion } from "../ai-provider.interface.js";

/** Thrown whenever an AI feature runs without a configured AI provider. */
export class AIUnavailableError extends Error {
  constructor(reason: string) {
    super(`AI provider unavailable: ${reason}`);
    this.name = "AIUnavailableError";
  }
}

/**
 * Used when no real AI provider is configured. It never returns text: every
 * call fails, so each feature takes its rule-based path and labels its output
 * RULE_BASED. Nothing is ever presented as an AI answer without a real model.
 */
export class UnavailableAIProvider implements AIProvider {
  readonly name = "none";
  constructor(readonly reason: string) {}

  generateCompletion(): Promise<AIProviderCompletion> {
    return Promise.reject(new AIUnavailableError(this.reason));
  }
}
