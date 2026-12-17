import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/prisma.js", () => ({ prisma: {} }));

const { parseCorsOrigins } = await import("../../src/app.js");

describe("parseCorsOrigins", () => {
  it("keeps a single origin as a string", () => {
    expect(parseCorsOrigins("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("splits a comma-separated list, trimming spaces, trailing slashes and empty entries", () => {
    expect(parseCorsOrigins("http://localhost:3000, http://localhost:3001/ ,,http://localhost:3002")).toEqual([
      "http://localhost:3000",
      "http://localhost:3001",
      "http://localhost:3002",
    ]);
  });
});
