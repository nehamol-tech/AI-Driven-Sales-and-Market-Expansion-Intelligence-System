import { describe, expect, it } from "vitest";
import type { FmsSyncStatusDTO } from "@ai-sales/shared";
import { importSummary, syncBroughtNewData } from "@/hooks/use-sync-status";

const status = (at: string | null): FmsSyncStatusDTO => ({
  lastSuccessAt: "2026-12-07T06:20:00.000Z",
  syncError: null,
  lastImport: at ? { at, inserted: 40, updated: 0, cancelled: 0, insertedBills: [] } : null,
  lastRun: { inserted: 0, updated: 0, cancelled: 0 },
});

describe("sync auto-refresh", () => {
  it("refreshes only when a sync changed data after the page loaded", () => {
    expect(syncBroughtNewData(undefined, status("2026-12-07T06:20:00.000Z"))).toBe(false); // first look: baseline only
    expect(syncBroughtNewData("2026-12-07T06:20:00.000Z", status("2026-12-07T06:20:00.000Z"))).toBe(false); // nothing new
    expect(syncBroughtNewData("2026-12-07T06:20:00.000Z", status("2026-12-07T06:25:00.000Z"))).toBe(true);
    expect(syncBroughtNewData(null, status("2026-12-07T06:25:00.000Z"))).toBe(true); // first import since the server started
    expect(syncBroughtNewData("2026-12-07T06:20:00.000Z", status(null))).toBe(false); // server restarted: no data change
  });

  it("describes what a sync changed", () => {
    expect(importSummary({ inserted: 40, updated: 0, cancelled: 0 })).toBe("40 new bills imported");
    expect(importSummary({ inserted: 1, updated: 2, cancelled: 1 })).toBe("1 new bill imported, 2 bills updated, 1 cancelled");
  });
});
