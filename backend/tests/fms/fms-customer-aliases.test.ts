import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCustomerAliasIndex, loadReviewedAliases } from "../../src/modules/fms/fms-customer-aliases.js";

// Fictional customers only.
const filed = (sheet: string, account: string) => ({ customerName: account, metadata: { fms: { customerName: sheet } } });
const none = new Set<string>();

describe("buildCustomerAliasIndex (learned from filed records)", () => {
  it("learns a spelling consistently filed under one different name (case/space-insensitive)", () => {
    const idx = buildCustomerAliasIndex([filed("Blue Fin Traders", "Bluefin Traders"), filed("blue fin traders ", "Bluefin Traders")], none);
    expect(idx.resolve("BLUE FIN TRADERS")).toEqual({ kind: "alias", target: "Bluefin Traders", origin: "learned" });
    expect(idx.size).toEqual({ learned: 1, reviewed: 0, ambiguous: 0 });
  });

  it("a spelling filed under two names is ambiguous, never guessed", () => {
    const idx = buildCustomerAliasIndex([filed("Northwind Fastners", "Northwind Fasteners"), filed("Northwind Fastners", "Northwind Fasteners Pvt. Ltd.")], none);
    expect(idx.resolve("Northwind Fastners")).toEqual({ kind: "ambiguous", targets: 2 });
  });

  it("a spelling sometimes filed as itself is ambiguous", () => {
    const idx = buildCustomerAliasIndex([filed("Harbor Light", "Harbour Light"), filed("Harbor Light", "Harbor Light")], none);
    expect(idx.resolve("Harbor Light").kind).toBe("ambiguous");
  });

  it("an existing Account with the exact spelling always wins (learned or reviewed)", () => {
    const idx = buildCustomerAliasIndex([filed("Blue Fin Traders", "Bluefin Traders")], new Set(["blue fin traders"]), new Map([["Blue Fin Traders", "Bluefin Traders"]]));
    expect(idx.resolve("Blue Fin Traders")).toEqual({ kind: "none" });
  });

  it("ignores records with no sheet spelling, blank names or missing-customer placeholders", () => {
    const idx = buildCustomerAliasIndex(
      [
        { customerName: "Bluefin Traders", metadata: null },
        { customerName: "Bluefin Traders", metadata: { fms: {} } },
        filed("  ", "Bluefin Traders"),
        filed("Blue Fin Traders", "   "),
      ],
      none,
    );
    expect(idx.size).toEqual({ learned: 0, reviewed: 0, ambiguous: 0 });
  });

  it("names it has never seen resolve to themselves", () => {
    expect(buildCustomerAliasIndex([], none).resolve("Anything Co")).toEqual({ kind: "none" });
  });

  it("reviewed entries take precedence over learned ones", () => {
    const idx = buildCustomerAliasIndex([filed("Blue Fin Traders", "Bluefin Traders")], none, new Map([["blue fin traders", "Bluefin Traders (Main)"]]));
    expect(idx.resolve("Blue Fin Traders")).toEqual({ kind: "alias", target: "Bluefin Traders (Main)", origin: "reviewed" });
  });
});

describe("loadReviewedAliases", () => {
  const dir = mkdtempSync(join(tmpdir(), "aliases-"));
  const write = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };

  it("unset → empty", () => expect(loadReviewedAliases(undefined).size).toBe(0));

  it("reads a JSON object of spelling → account name", () => {
    expect([...loadReviewedAliases(write("ok.json", JSON.stringify({ "Harbor Light": "Harbour Light" })))]).toEqual([["Harbor Light", "Harbour Light"]]);
  });

  it.each([
    ["bad.json", "{not json"],
    ["array.json", "[]"],
    ["blank.json", JSON.stringify({ "Harbor Light": "" })],
    ["number.json", JSON.stringify({ "Harbor Light": 5 })],
  ])("rejects a malformed file (%s) without echoing its contents", (name, body) => {
    let message = "";
    try {
      loadReviewedAliases(write(name, body));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/FMS_CUSTOMER_ALIASES_FILE/);
    expect(message).not.toContain("Harbor");
  });

  it("a missing file is an error, not silently empty", () => {
    expect(() => loadReviewedAliases(join(dir, "nope.json"))).toThrow(/FMS_CUSTOMER_ALIASES_FILE/);
  });
});
