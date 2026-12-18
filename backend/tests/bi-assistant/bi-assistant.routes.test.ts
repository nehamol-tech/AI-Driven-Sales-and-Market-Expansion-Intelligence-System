import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";

/* Access control for /api/bi-assistant — enforced on the server. Prisma is
 * mocked with the user lookup only, so a request that got past the role
 * check would fail loudly rather than touch any data. */

const findUniqueUser = vi.fn();
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => findUniqueUser(...args) } },
}));
vi.mock("../../src/modules/fms/fms-client.factory.js", () => ({
  isFmsConfigured: () => false,
  getFmsClient: () => null,
  getCachedFmsClient: () => null,
}));

const { createApp } = await import("../../src/app.js");
const { signSessionToken } = await import("../../src/lib/jwt.js");
const { SESSION_COOKIE_NAME } = await import("../../src/config/constants.js");
const app = createApp();
const cookieFor = (role: "ADMIN" | "MANAGER" | "SALES_USER") => `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: "u1", role, companyId: "c1" })}`;

const ENDPOINTS: [string, string][] = [
  ["post", "/api/bi-assistant/ask"],
  ["get", "/api/bi-assistant/conversations"],
  ["get", "/api/bi-assistant/conversations/abc"],
  ["get", "/api/bi-assistant/messages/abc/evidence"],
  ["get", "/api/bi-assistant/bills/3952"],
];

describe("/api/bi-assistant access", () => {
  beforeEach(() => findUniqueUser.mockReset());

  it.each(ENDPOINTS)("%s %s requires a session", async (method, url) => {
    const res = await (request(app) as any)[method](url).send({ question: "total sales" });
    expect(res.status).toBe(401);
  });

  it.each(ENDPOINTS)("%s %s is refused for SALES_USER (mapping to customers not verified yet)", async (method, url) => {
    findUniqueUser.mockResolvedValue({ id: "u1", role: "SALES_USER", companyId: "c1", isActive: true });
    const res = await (request(app) as any)[method](url).set("Cookie", cookieFor("SALES_USER")).send({ question: "total sales" });
    expect(res.status).toBe(403);
  });

  it("validates the question before doing any work (MANAGER)", async () => {
    findUniqueUser.mockResolvedValue({ id: "u1", role: "MANAGER", companyId: "c1", isActive: true });
    const res = await request(app).post("/api/bi-assistant/ask").set("Cookie", cookieFor("MANAGER")).send({ question: "x".repeat(501) });
    expect(res.status).toBe(400);
  });

  it("rejects a non-numeric bill number (ADMIN)", async () => {
    findUniqueUser.mockResolvedValue({ id: "u1", role: "ADMIN", companyId: "c1", isActive: true });
    const res = await request(app).get("/api/bi-assistant/bills/abc").set("Cookie", cookieFor("ADMIN"));
    expect(res.status).toBe(400);
  });
});

describe("/api/bi-assistant input validation (MANAGER)", () => {
  beforeEach(() => findUniqueUser.mockResolvedValue({ id: "u1", role: "MANAGER", companyId: "c1", isActive: true }));
  const post = (body: unknown) => request(app).post("/api/bi-assistant/ask").set("Cookie", cookieFor("MANAGER")).send(body as object);

  it("rejects unknown fields, control characters and malformed ids", async () => {
    expect((await post({ question: "total sales", userId: "someone-else" })).status).toBe(400);
    expect((await post({ question: "total\u0000sales" })).status).toBe(400);
    expect((await post({ question: "total sales", conversationId: "../../etc" })).status).toBe(400);
    expect((await post({ question: "x" })).status).toBe(400);
  });

  it("rejects malformed path ids and page sizes", async () => {
    const get = (url: string) => request(app).get(url).set("Cookie", cookieFor("MANAGER"));
    expect((await get("/api/bi-assistant/conversations/abc'%20OR%201=1")).status).toBe(400);
    expect((await get("/api/bi-assistant/messages/abc/evidence")).status).toBe(400);
    expect((await get("/api/bi-assistant/messages/ckabcdefghijklmnopqrst/evidence?pageSize=100000")).status).toBe(400);
    expect((await get("/api/bi-assistant/bills/1;DROP")).status).toBe(400);
  });

  it("a deactivated user's session is refused", async () => {
    findUniqueUser.mockResolvedValue({ id: "u1", role: "ADMIN", companyId: "c1", isActive: false });
    const res = await request(app).get("/api/bi-assistant/conversations").set("Cookie", cookieFor("ADMIN"));
    expect(res.status).toBe(401);
  });
});
