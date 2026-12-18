import "dotenv/config";
import { z } from "zod";

const booleanFlag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  AI_PROVIDER: z.enum(["openai", "anthropic", "mock"]).default("mock"),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  // Explicit approval to send business data (customer names, sales figures,
  // accounts) to an external AI provider. Off unless exactly "true": an
  // AI_PROVIDER plus an API key alone never enables external AI
  // (lib/ai/ai-provider.factory.ts).
  EXTERNAL_AI_DATA_APPROVED: booleanFlag,
  LEAD_RESCORE_COOLDOWN_HOURS: z.coerce.number().positive().default(24),
  META_ADS_CLIENT_ID: z.string().optional(),
  META_ADS_CLIENT_SECRET: z.string().optional(),
  GOOGLE_ADS_CLIENT_ID: z.string().optional(),
  GOOGLE_ADS_CLIENT_SECRET: z.string().optional(),
  CREDENTIAL_ENCRYPTION_KEY: z.string().optional(),
  // Read-only Google Apps Script Web App URL that proxies the FMS Google
  // Sheet. Optional — when unset, the /api/fms endpoint reports
  // `configured: false` rather than fabricating data (see fms-client.factory.ts).
  FMS_API_URL: z.string().url().optional(),
  // Read-only paginated Apps Script Web App (?sheet=&limit=&offset=) for the
  // same sheets. Optional — when set, normal FMS reads use it; FMS_API_URL is
  // still used for sheets only it serves ("FMS Response") and as the fallback
  // when this is unset (see fms-client.factory.ts).
  FMS_PAGED_API_URL: z.string().url().optional(),
  // Automatic FMS sync (fms-auto-sync.ts): runs the "FMS Response" history
  // sync in the background. Off unless explicitly "true".
  FMS_AUTO_SYNC_ENABLED: booleanFlag,
  FMS_AUTO_SYNC_INTERVAL_MINUTES: z.coerce.number().min(1).default(5),
  // Negative Bill Amount rows in "FMS Response" are adjustments/reversals of
  // the bill with the same Bill No. (net amount) rather than invalid rows.
  FMS_NEGATIVE_ADJUSTMENTS_ENABLED: booleanFlag,
  // Which company the sheet belongs to; optional while there is only one.
  FMS_AUTO_SYNC_COMPANY_ID: z.string().min(1).optional(),
  // Optional path to a reviewed JSON file of customer-name spelling variants
  // ({"sheet spelling": "Existing Account name"}) for the FMS history sync.
  // Kept out of source control: it holds real customer names.
  FMS_CUSTOMER_ALIASES_FILE: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

/** Minimum JWT_SECRET length in production. */
export const MIN_PRODUCTION_SECRET_LENGTH = 32;

/** Placeholder / sample / test values that must never sign production sessions. */
const KNOWN_WEAK_SECRETS = new Set([
  "test-secret-key-not-for-production-use-only",
  "replace-with-a-long-random-string",
  "replace-with-a-long-random-secret",
  "secret",
  "changeme",
  "jwt-secret",
]);
const PLACEHOLDER_PATTERN = /replace[-_ ]?with|change[-_ ]?me|your[-_ ]|example|placeholder|not[-_ ]for[-_ ]production|dummy|sample|default[-_ ]secret|^x+$/i;

/** Shannon entropy in bits per character. */
function bitsPerChar(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Problems with a production JWT_SECRET. Messages never include the value.
 * Strong = at least 32 characters of random-looking material (e.g. the output
 * of `openssl rand -base64 48`), not a known placeholder.
 */
export function jwtSecretProblems(secret: string): string[] {
  const problems: string[] = [];
  if (secret.length < MIN_PRODUCTION_SECRET_LENGTH) problems.push(`JWT_SECRET must be at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production`);
  if (KNOWN_WEAK_SECRETS.has(secret.trim().toLowerCase()) || PLACEHOLDER_PATTERN.test(secret)) {
    problems.push("JWT_SECRET is a known placeholder or test value");
  }
  const distinct = new Set(secret).size;
  if (distinct < 12 || bitsPerChar(secret) < 3.5) problems.push("JWT_SECRET does not look random (too few distinct characters); generate it with a cryptographic random generator");
  return problems;
}

function isLocalOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export interface ParseEnvOptions {
  /** True when running the compiled build (dist/) — the production artefact. */
  compiledBuild: boolean;
}

/**
 * Parses and validates the environment. Throws (listing variable names and
 * rules only — never values) when the configuration is unsafe:
 * - the compiled build refuses to start without an explicit NODE_ENV;
 * - a compiled build serving non-localhost origins must run with NODE_ENV=production
 *   (so session cookies are always Secure there);
 * - production requires a strong, non-placeholder JWT_SECRET.
 * Local development (tsx, src/) keeps its defaults.
 */
export function parseEnv(source: NodeJS.ProcessEnv, options: ParseEnvOptions): Env {
  // Under vitest we don't want a missing .env to blow up test collection —
  // tests that need real env values set them explicitly.
  const isTest = source.NODE_ENV === "test" || source.VITEST === "true";

  const problems: string[] = [];
  if (options.compiledBuild && !isTest && (source.NODE_ENV === undefined || source.NODE_ENV.trim() === "")) {
    problems.push("NODE_ENV must be set explicitly when running the compiled build (use NODE_ENV=production in production)");
  }

  const parsed = envSchema.safeParse({
    ...source,
    DATABASE_URL: source.DATABASE_URL ?? (isTest ? "postgresql://test:test@localhost:5432/test" : undefined),
    JWT_SECRET: source.JWT_SECRET ?? (isTest ? "test-secret-key-not-for-production-use-only" : undefined),
  });

  if (!parsed.success) {
    for (const [field, messages] of Object.entries(parsed.error.flatten().fieldErrors)) {
      problems.push(`${field}: ${(messages ?? []).join("; ")}`);
    }
    throw new EnvValidationError(problems);
  }

  const env = parsed.data;
  if (env.NODE_ENV === "production") {
    problems.push(...jwtSecretProblems(env.JWT_SECRET));
  } else if (options.compiledBuild && !isTest) {
    const remote = env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter((o) => o && !isLocalOrigin(o));
    if (remote.length > 0) {
      problems.push("NODE_ENV must be production when the compiled build serves non-localhost origins (CORS_ORIGIN) — otherwise session cookies would not be Secure");
    }
  }
  if (problems.length > 0) throw new EnvValidationError(problems);
  return env;
}

export class EnvValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n- ${problems.join("\n- ")}`);
    this.name = "EnvValidationError";
  }
}

/** The compiled server runs from dist/; tsx (local development) and vitest run from src/. */
function isCompiledBuild(): boolean {
  return /[\\/]dist[\\/]/.test(new URL(import.meta.url).pathname);
}

function loadEnv(): Env {
  try {
    return parseEnv(process.env, { compiledBuild: isCompiledBuild() });
  } catch (err) {
    // Names and rules only — values (secrets, URLs) are never printed.
    console.error(err instanceof EnvValidationError ? err.message : "Invalid environment configuration");
    throw err;
  }
}

export const env = loadEnv();
