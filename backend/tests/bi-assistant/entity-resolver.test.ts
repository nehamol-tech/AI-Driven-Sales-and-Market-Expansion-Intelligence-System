import { describe, it, expect } from "vitest";
import { buildEntityIndex, findEntity } from "../../src/modules/bi-assistant/entity-resolver.js";
import { replaceMention, stripMention } from "../../src/modules/bi-assistant/bi-assistant.service.js";

// Fictional names only.
const customers = [
  { id: "a1", name: "Example Hardwares" },
  { id: "a2", name: "Sample Tools & Metals" },
  { id: "a3", name: "Demo Weld Products Pvt Ltd" },
  { id: "a4", name: "T.E.S.T Engineering Co" },
  { id: "a5", name: "Test Engineering Co" },
  { id: "a6", name: "Demo Traders" },
];
const index = buildEntityIndex(customers);

describe("findEntity", () => {
  it("matches a full name regardless of case, punctuation and '&'", () => {
    expect(findEntity("sales of example hardwares this month", index)).toMatchObject({ status: "matched", entity: { id: "a1" } });
    expect(findEntity("sample tools and metals", index)).toMatchObject({ status: "matched", entity: { id: "a2" } });
  });

  it("ignores 'Pvt Ltd' / 'Co' style suffixes", () => {
    expect(findEntity("tell me about demo weld products", index)).toMatchObject({ status: "matched", entity: { id: "a3" } });
  });

  it("only the first words of a name: asks to confirm, never picks (even with one candidate)", () => {
    expect(findEntity("how is demo weld doing", index)).toMatchObject({ status: "ambiguous", partial: true, candidates: [{ id: "a3" }] });
  });

  it("reports near-identical names as ambiguous instead of picking one", () => {
    const m = findEntity("test engineering outstanding", index);
    expect(m.status).toBe("ambiguous");
    if (m.status === "ambiguous") expect(m.candidates.map((c) => c.id).sort()).toEqual(["a4", "a5"]);
  });

  it("an exactly quoted name resolves an ambiguity", () => {
    expect(findEntity('outstanding "T.E.S.T Engineering Co"', index)).toMatchObject({ status: "matched", entity: { id: "a4" } });
    expect(findEntity('outstanding "Test Engineering Co"', index)).toMatchObject({ status: "matched", entity: { id: "a5" } });
  });

  it("never matches on generic words alone and never invents a name", () => {
    expect(findEntity("total sales this month", index)).toEqual({ status: "none" });
    expect(findEntity("top traders", index)).toEqual({ status: "none" });
    expect(findEntity("sales of Unknown Customer Name", index)).toEqual({ status: "none" });
  });

  it("clarification options rewrite the question with the exact name", () => {
    expect(replaceMention("outstanding for test engineering", "test engineering", "T.E.S.T Engineering Co")).toBe('outstanding for "T.E.S.T Engineering Co"');
    expect(replaceMention("sales of x", "y", "Demo $& Co")).toBe('sales of x "Demo $& Co"');
    expect(stripMention("and for Demo Weld Products", "demo weld products").trim()).toBe("and for");
  });
});
