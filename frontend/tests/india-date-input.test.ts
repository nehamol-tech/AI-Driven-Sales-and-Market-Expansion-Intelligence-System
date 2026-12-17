import { describe, expect, it } from "vitest";
import { indiaDateInput } from "@/lib/utils";

describe("indiaDateInput", () => {
  it("gives the India calendar day of a bill stored at India midnight", () => {
    expect(indiaDateInput("2026-12-06T18:30:00.000Z")).toBe("2026-12-07");
  });
  it("keeps plain-UTC-midnight manual dates on the same day", () => {
    expect(indiaDateInput("2026-08-10T00:00:00.000Z")).toBe("2026-08-10");
  });
});
