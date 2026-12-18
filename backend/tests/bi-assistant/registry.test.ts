import { describe, expect, it } from "vitest";
import { BI_INTENTS } from "../../src/modules/bi-assistant/intent-rules.js";
import { BI_TOOLS, CUSTOMER_INTENTS, CUSTOMER_REQUIRED_INTENTS, NO_PERIOD_INTENTS, SHEETS_FOR_INTENT } from "../../src/modules/bi-assistant/registry.js";
import { SHEETS_FOR_INTENT as FROM_PREFETCH } from "../../src/modules/bi-assistant/prefetch.js";

/** The values the service and prefetch.ts hard-coded before the registry existed. */
const BEFORE = {
  noPeriod: ["bill_lookup", "data_freshness", "lapsed_customers", "outstanding", "help", "product_question", "fulfilment_question"],
  customer: ["sales_summary", "sales_trend", "compare_periods", "customer_profile", "outstanding"],
  sheets: {
    outstanding: [
      { sheet: "Account_Process", limit: 10000 },
      { sheet: "Customer_Database", limit: 1000 },
    ],
    bill_lookup: [{ sheet: "Account_Process", limit: 10000 }],
  },
  productReason:
    "Product-level questions can't be answered reliably yet: products and quantities are typed as free text in the FMS Response sheet's \"Product & Qty\" column (e.g. several items in one cell), so they cannot be added up without guessing. Ask about a single bill (\"bill 1234\") to see its product text.",
  /** Phase 2 intents, added deliberately (none reads a live sheet). */
  phase2NoPeriod: ["outstanding_trend", "app_module_records", "salesperson_activity", "customer_order_frequency"],
  phase2Customer: ["customer_order_frequency"],
  fulfilmentReason: "Step-by-step fulfilment questions aren't answered here yet. The Order Fulfilment page shows each bill's FMS steps; for one bill's dispatch details, ask \"bill 1234\".",
};

describe("tool registry", () => {
  it("has exactly one entry per intent, keyed by its own intent", () => {
    expect(Object.keys(BI_TOOLS).sort()).toEqual([...BI_INTENTS].sort());
    for (const [key, spec] of Object.entries(BI_TOOLS)) expect(spec.intent).toBe(key);
  });

  it("derives the same no-period and customer intent sets as before, plus only the Phase 2 additions", () => {
    expect([...NO_PERIOD_INTENTS].sort()).toEqual([...BEFORE.noPeriod, ...BEFORE.phase2NoPeriod].sort());
    expect([...CUSTOMER_INTENTS].sort()).toEqual([...BEFORE.customer, ...BEFORE.phase2Customer].sort());
  });

  it("asks for a customer (instead of answering for all) only for the profile and order-frequency tools", () => {
    expect([...CUSTOMER_REQUIRED_INTENTS].sort()).toEqual(["customer_order_frequency", "customer_profile"]);
  });

  it("explains why an outstanding trend can't be calculated, instead of showing today's outstanding", () => {
    const spec = BI_TOOLS.outstanding_trend;
    expect(spec.kind).toBe("not_supported");
    if (spec.kind === "not_supported") expect(spec.reason).toMatch(/keeps no record of past balances/);
  });

  it("makes the same live sheet reads as before (and prefetch.ts re-exports them)", () => {
    expect(JSON.parse(JSON.stringify(SHEETS_FOR_INTENT))).toEqual(BEFORE.sheets);
    expect(FROM_PREFETCH).toBe(SHEETS_FOR_INTENT);
  });

  it("keeps the not-supported explanations word for word", () => {
    expect(BI_TOOLS.product_question).toMatchObject({ kind: "not_supported", reason: BEFORE.productReason });
    expect(BI_TOOLS.fulfilment_question).toMatchObject({ kind: "not_supported", reason: BEFORE.fulfilmentReason });
  });

  it("every tool is ADMIN/MANAGER only (matching the route) and declares its data sources", () => {
    for (const spec of Object.values(BI_TOOLS)) {
      expect([...spec.roles].sort()).toEqual(["ADMIN", "MANAGER"]);
      expect(spec.sources.length).toBeGreaterThan(0);
      if (spec.kind === "tool") expect(typeof spec.run).toBe("function");
    }
  });

  it("only tools that read a sheet declare the sheet as a source, and vice versa", () => {
    for (const spec of Object.values(BI_TOOLS)) {
      const readsSheet = spec.kind === "tool" && spec.sheets.length > 0;
      expect(spec.sources.includes("account_process_sheet")).toBe(readsSheet);
    }
  });
});
