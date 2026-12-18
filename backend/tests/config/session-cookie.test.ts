import { describe, expect, it, vi } from "vitest";
import type { Response } from "express";

const fakeEnv: Record<string, unknown> = { NODE_ENV: "production" };
vi.mock("../../src/config/env.js", () => ({ env: fakeEnv }));
const { setSessionCookie, clearSessionCookie } = await import("../../src/lib/cookies.js");

function capture() {
  const calls: Array<{ kind: string; options: Record<string, unknown> }> = [];
  const res = {
    cookie: (_n: string, _v: string, options: Record<string, unknown>) => calls.push({ kind: "set", options }),
    clearCookie: (_n: string, options: Record<string, unknown>) => calls.push({ kind: "clear", options }),
  } as unknown as Response;
  return { res, calls };
}

describe("session cookie", () => {
  it("is Secure, HttpOnly and SameSite=Lax in production (set and clear)", () => {
    fakeEnv.NODE_ENV = "production";
    const { res, calls } = capture();
    setSessionCookie(res, "token");
    clearSessionCookie(res);
    for (const c of calls) expect(c.options).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
  });

  it("is not Secure in local development (http://localhost keeps working)", () => {
    fakeEnv.NODE_ENV = "development";
    const { res, calls } = capture();
    setSessionCookie(res, "token");
    expect(calls[0].options).toMatchObject({ secure: false, httpOnly: true });
  });
});
