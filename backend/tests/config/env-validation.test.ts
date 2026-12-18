import { describe, expect, it, vi } from "vitest";
import { EnvValidationError, jwtSecretProblems, MIN_PRODUCTION_SECRET_LENGTH, parseEnv } from "../../src/config/env.js";

// A 48-char random-looking value (generated for this test only; signs nothing).
const STRONG = "q7Zt2Lx9Vb4Nw1Kc8Rf3Hs6Jm0Pd5Gy-Ue_Ta2Wo7Xi4Ql9E";
const DB = "postgresql://u:p@localhost:5432/db";
const base = { DATABASE_URL: DB };
const compiled = { compiledBuild: true };
const source = { compiledBuild: false };

function problemsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (err) {
    if (err instanceof EnvValidationError) return err.problems;
    throw err;
  }
  return [];
}

describe("production startup validation", () => {
  it("starts with NODE_ENV=production and a strong secret", () => {
    const env = parseEnv({ ...base, NODE_ENV: "production", JWT_SECRET: STRONG, CORS_ORIGIN: "https://sales.example.com" }, compiled);
    expect(env.NODE_ENV).toBe("production");
  });

  it("the compiled build refuses to start when NODE_ENV is missing or blank", () => {
    for (const NODE_ENV of [undefined, "", "  "]) {
      const problems = problemsOf(() => parseEnv({ ...base, JWT_SECRET: STRONG, ...(NODE_ENV === undefined ? {} : { NODE_ENV }) }, compiled));
      expect(problems.join("\n")).toMatch(/NODE_ENV must be set explicitly/);
    }
  });

  it.each(["prod", "Production", "staging", "PRODUCTION"])("refuses an invalid NODE_ENV (%s)", (NODE_ENV) => {
    expect(problemsOf(() => parseEnv({ ...base, NODE_ENV, JWT_SECRET: STRONG }, compiled)).join("\n")).toMatch(/NODE_ENV/);
  });

  it("a compiled build serving a non-localhost origin must be NODE_ENV=production (so cookies are Secure)", () => {
    const problems = problemsOf(() => parseEnv({ ...base, NODE_ENV: "development", JWT_SECRET: STRONG, CORS_ORIGIN: "https://sales.example.com" }, compiled));
    expect(problems.join("\n")).toMatch(/NODE_ENV must be production/);
    const listed = problemsOf(() => parseEnv({ ...base, NODE_ENV: "development", JWT_SECRET: STRONG, CORS_ORIGIN: "http://localhost:3000, https://sales.example.com" }, compiled));
    expect(listed.join("\n")).toMatch(/NODE_ENV must be production/);
  });

  it.each([
    ["too short", "aB3$dE6^gH9*jK2@"],
    ["the test secret", "test-secret-key-not-for-production-use-only"],
    ["the .env.example placeholder", "replace-with-a-long-random-secret"],
    ["a placeholder padded to length", "replace-with-a-long-random-string-0123456789"],
    ["changeme padded", "changeme-changeme-changeme-changeme-1"],
    ["a repeated character", "x".repeat(64)],
    ["low variety", "abababababababababababababababab12"],
    ["'secret'", "secret"],
  ])("production rejects a weak JWT_SECRET: %s", (_label, JWT_SECRET) => {
    const problems = problemsOf(() => parseEnv({ ...base, NODE_ENV: "production", JWT_SECRET }, compiled));
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((p) => p.includes("JWT_SECRET"))).toBe(true);
  });

  it("production with no JWT_SECRET at all refuses to start", () => {
    expect(problemsOf(() => parseEnv({ ...base, NODE_ENV: "production" }, compiled)).join("\n")).toMatch(/JWT_SECRET/);
  });

  it("the minimum is 32 characters", () => {
    expect(MIN_PRODUCTION_SECRET_LENGTH).toBe(32);
    expect(jwtSecretProblems(STRONG.slice(0, 31)).join()).toMatch(/at least 32/);
    expect(jwtSecretProblems(STRONG.slice(0, 32))).toEqual([]);
  });

  it("never includes the secret (or other values) in the error or the log", () => {
    const leaky = "replace-with-SUPER-SENSITIVE-VALUE-123456789";
    const err = (() => {
      try {
        parseEnv({ DATABASE_URL: "postgresql://admin:db-password-xyz@db.internal:5432/prod", NODE_ENV: "production", JWT_SECRET: leaky }, compiled);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err).toBeInstanceOf(EnvValidationError);
    expect(err!.message).not.toContain(leaky);
    expect(err!.message).not.toContain("SUPER-SENSITIVE");
    expect(err!.message).not.toContain("db-password-xyz");
  });

  it("module load logs only names and rules, never the secret", async () => {
    const leaky = "replace-with-SUPER-SENSITIVE-VALUE-123456789";
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    const saved = { ...process.env };
    try {
      vi.resetModules();
      // NODE_ENV=production overrides the vitest fallback, as in a real deployment.
      Object.assign(process.env, { NODE_ENV: "production", JWT_SECRET: leaky, DATABASE_URL: DB });
      await expect(import("../../src/config/env.js")).rejects.toBeInstanceOf(Error);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
      spy.mockRestore();
      vi.resetModules();
    }
    expect(logged.join("\n")).toMatch(/JWT_SECRET/);
    expect(logged.join("\n")).not.toContain("SUPER-SENSITIVE");
  });
});

describe("local development and tests are unchanged", () => {
  it("tsx/src development keeps its defaults: NODE_ENV may be omitted, any non-empty secret works", () => {
    const env = parseEnv({ ...base, JWT_SECRET: "dev" }, source);
    expect(env.NODE_ENV).toBe("development");
  });

  it("the compiled build can still run locally with an explicit NODE_ENV=development on localhost", () => {
    expect(parseEnv({ ...base, NODE_ENV: "development", JWT_SECRET: "dev", CORS_ORIGIN: "http://localhost:3000,http://127.0.0.1:3001" }, compiled).NODE_ENV).toBe("development");
  });

  it("tests keep their fallback secret and database URL", () => {
    const env = parseEnv({ VITEST: "true" }, compiled);
    expect(env.NODE_ENV).toBe("development");
    expect(env.JWT_SECRET).toBe("test-secret-key-not-for-production-use-only");
  });

  it("EXTERNAL_AI_DATA_APPROVED defaults to false and only the exact string 'true' enables it", () => {
    expect(parseEnv({ ...base, JWT_SECRET: "dev" }, source).EXTERNAL_AI_DATA_APPROVED).toBe(false);
    expect(parseEnv({ ...base, JWT_SECRET: "dev", EXTERNAL_AI_DATA_APPROVED: "false" }, source).EXTERNAL_AI_DATA_APPROVED).toBe(false);
    expect(parseEnv({ ...base, JWT_SECRET: "dev", EXTERNAL_AI_DATA_APPROVED: "true" }, source).EXTERNAL_AI_DATA_APPROVED).toBe(true);
    for (const v of ["TRUE", "yes", "1", "on"]) {
      expect(problemsOf(() => parseEnv({ ...base, JWT_SECRET: "dev", EXTERNAL_AI_DATA_APPROVED: v }, source)).join()).toMatch(/EXTERNAL_AI_DATA_APPROVED/);
    }
  });

  it("FMS_NEGATIVE_ADJUSTMENTS_ENABLED still defaults to false", () => {
    expect(parseEnv({ ...base, JWT_SECRET: "dev" }, source).FMS_NEGATIVE_ADJUSTMENTS_ENABLED).toBe(false);
  });
});
