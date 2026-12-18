import { describe, it, expect } from "vitest";
import { classifySync } from "../../src/modules/bi-assistant/sync-state.js";

const now = new Date("2026-12-17T10:00:00Z");
const min = (m: number) => new Date(now.getTime() - m * 60_000);
const base = { autoSyncEnabled: true, intervalMs: 5 * 60_000, now };

describe("classifySync", () => {
  it("fresh when the last success is recent", () => {
    expect(classifySync({ ...base, lastSuccessAt: min(3), lastFailureAt: null })).toMatchObject({ state: "fresh" });
    expect(classifySync({ ...base, lastSuccessAt: min(16), lastFailureAt: null }).state).toBe("fresh"); // within 3 intervals + 1 min
  });
  it("stale when the last success is older than three intervals", () => {
    const r = classifySync({ ...base, lastSuccessAt: min(17), lastFailureAt: null });
    expect(r.state).toBe("stale");
    expect(r.message).toContain("17 minutes ago");
  });
  it("failed when the newest attempt failed after the last success — without the error text", () => {
    const r = classifySync({ ...base, lastSuccessAt: min(20), lastFailureAt: min(2) });
    expect(r.state).toBe("failed");
    expect(r.message).toContain("last successful sync, 20 minutes ago");
    expect(classifySync({ ...base, lastSuccessAt: null, lastFailureAt: min(1) }).state).toBe("failed");
  });
  it("a failure older than the last success does not count", () => {
    expect(classifySync({ ...base, lastSuccessAt: min(1), lastFailureAt: min(6) }).state).toBe("fresh");
  });
  it("unknown when nothing has finished since start-up, or automatic sync is off", () => {
    expect(classifySync({ ...base, lastSuccessAt: null, lastFailureAt: null }).state).toBe("unknown");
    expect(classifySync({ ...base, autoSyncEnabled: false, lastSuccessAt: min(1), lastFailureAt: null }).state).toBe("unknown");
  });
});
