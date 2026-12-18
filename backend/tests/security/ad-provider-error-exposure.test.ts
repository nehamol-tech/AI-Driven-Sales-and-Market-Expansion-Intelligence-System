/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import type { AdPlatformClient } from "../../src/modules/advertising/ad-platform-clients/ad-platform-client.interface.js";

/* -------------------------------------------------------------------------
 * Advertising OAuth / sync: a third-party provider's error text must never
 * reach the client. The fake errors below carry an access token, a client
 * secret, a URL and a stack trace. Prisma and the platform client are
 * mocked — no network, no database.
 * ---------------------------------------------------------------------- */

const PROVIDER_ERROR = Object.assign(
  new Error(
    'OAuthException: Error validating access token: https://graph.facebook.com/v19.0/oauth/access_token?client_secret=FAKESECRET999&code=AQDfakecode&access_token=EAAGfaketoken123 {"error":{"fbtrace_id":"AbCdEf"}}',
  ),
  { stack: "Error: OAuthException\n    at MetaAdsClient.exchangeCodeForTokens (C:\\app\\backend\\src\\modules\\advertising\\meta-ads.client.ts:88:11)" },
);
const LEAKS = [/graph\.facebook\.com/, /FAKESECRET999/, /EAAGfaketoken123/, /AQDfakecode/, /fbtrace/, /OAuthException/, /meta-ads\.client/, /C:\\\\app/, /\bat MetaAdsClient/];
const expectNoLeak = (body: unknown) => {
  const text = JSON.stringify(body);
  for (const re of LEAKS) expect(text, `leaked ${re}`).not.toMatch(re);
};

const findUniqueUser = vi.fn();
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => findUniqueUser(...a) },
    auditLog: { create: vi.fn(async () => ({})) },
    adAccountConnection: { upsert: vi.fn() },
  },
}));

const fakeClient: AdPlatformClient = {
  platform: "META",
  getAuthorizeUrl: (state: string) => `https://provider.test/authorize?state=${encodeURIComponent(state)}`,
  exchangeCodeForTokens: vi.fn(async () => {
    throw PROVIDER_ERROR;
  }),
  fetchCampaignsWithInsights: vi.fn(async () => []),
};
vi.mock("../../src/modules/advertising/ad-platform-clients/platform-client.factory.js", () => ({
  getPlatformClient: () => fakeClient,
  isPlatformConfigured: () => true,
}));

const warn = vi.fn();
vi.mock("../../src/lib/logger.js", () => ({
  logger: { warn: (...a: unknown[]) => warn(...a), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { createApp } = await import("../../src/app.js");
const { signSessionToken } = await import("../../src/lib/jwt.js");
const { SESSION_COOKIE_NAME } = await import("../../src/config/constants.js");
const { syncCampaignsFromPlatform } = await import("../../src/modules/advertising/ad-sync.service.js");
const { encryptSecret } = await import("../../src/lib/crypto.js");
const { env } = await import("../../src/config/env.js");

const app = createApp();
const adminCookie = () => {
  findUniqueUser.mockResolvedValue({ id: "u1", role: "ADMIN", companyId: "c1", isActive: true });
  return `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: "u1", role: "ADMIN", companyId: "c1" })}`;
};

beforeEach(() => {
  findUniqueUser.mockReset();
  warn.mockReset();
});

describe("advertising OAuth callback — provider errors", () => {
  it("returns a fixed 502 message; the provider's error (token, secret, URL, stack) is only logged, redacted", async () => {
    const cookie = adminCookie();
    const auth = await request(app).post("/api/advertising/connections/META/authorize").set("Cookie", cookie);
    expect(auth.status).toBe(200);
    const state = new URL(auth.body.url).searchParams.get("state")!;

    const res = await request(app)
      .get(`/api/advertising/connections/META/callback?code=AQDfakecode&state=${encodeURIComponent(state)}`)
      .set("Cookie", cookie);

    expect(res.status).toBe(502);
    expect(res.body.error.message).toMatch(/^Could not connect the META ad account/);
    expect(res.body.error.details).toBeUndefined();
    expectNoLeak(res.body);

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("OAuth token exchange failed");
    expect(logged).toContain("Error validating access token"); // useful part kept for diagnosis
    expect(logged).not.toMatch(/FAKESECRET999|EAAGfaketoken123|AQDfakecode|graph\.facebook\.com/);
  });

  it("an invalid state is a fixed 400, never echoing the state", async () => {
    const res = await request(app).get("/api/advertising/connections/META/callback?code=x&state=EAAGfaketoken123").set("Cookie", adminCookie());
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("EAAGfaketoken123");
  });
});

describe("advertising sync — per-campaign provider/database errors", () => {
  it("returns fixed per-campaign messages and logs the redacted detail", async () => {
    const originalKey = env.CREDENTIAL_ENCRYPTION_KEY;
    env.CREDENTIAL_ENCRYPTION_KEY = "test-exposure-encryption-key";
    try {
    const connection = { id: "conn_1", companyId: "c1", platform: "META", status: "CONNECTED", accessTokenEncrypted: encryptSecret("tok"), externalAccountId: "act_1" };
    const deps: any = {
      adAccountConnection: { findUnique: vi.fn(async () => connection), update: vi.fn(async () => connection) },
      adCampaign: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => {
          throw PROVIDER_ERROR;
        }),
        update: vi.fn(),
      },
      adSpendRecord: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    };
    const client: AdPlatformClient = {
      ...fakeClient,
      fetchCampaignsWithInsights: vi.fn(async () => [
        { externalCampaignId: "ext_1", name: "Fictional Campaign", startDate: "2026-01-01", endDate: null, isActive: true, spendByDate: [] },
      ]),
    };

    const result = await syncCampaignsFromPlatform(deps, client, "c1", "META");
    expect(result.errors).toEqual(["Campaign ext_1: could not be synced (details are in the server log)"]);
    expectNoLeak(result);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("Ad campaign could not be synced");
    expect(logged).not.toMatch(/FAKESECRET999|EAAGfaketoken123/);
    } finally {
      env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
    }
  });
});
