import { describe, it, expect } from "vitest";
import { buildEntityIndex, findEntity, similarity, suggestEntities } from "../../src/modules/bi-assistant/entity-resolver.js";

// Fictional names only.
const customers = [
  { id: "c1", name: "Example Hardwares" },
  { id: "c2", name: "Sample Tools & Metals" },
  { id: "c3", name: "Demo Weld Products Pvt Ltd" },
  { id: "c4", name: "H.E.X Engineering Co" },
  { id: "c5", name: "Hex Engineering Co" },
  { id: "c6", name: "Demo Traders" },
  { id: "c7", name: "Demo Traders Pune" },
  { id: "c8", name: "S K Trading Co" },
  { id: "c9", name: "S.K.Trading Co" },
  { id: "c10", name: "Kumar Electricals" },
  { id: "c11", name: "Kumaran Electricals" },
  { id: "c12", name: "The Studio Demo" },
  { id: "c13", name: "The Studio Demo Die Works" },
];
const index = buildEntityIndex(customers);

describe("customer matching — certain matches only", () => {
  it("split accounts written with and without dots are ambiguous, never merged", () => {
    const m = findEntity("outstanding for sk trading", index);
    expect(m.status).toBe("ambiguous");
    if (m.status === "ambiguous") expect(m.candidates.map((c) => c.id).sort()).toEqual(["c8", "c9"]);
    expect(findEntity("hex engineering sales", index).status).toBe("ambiguous");
  });

  it("a full name that begins other customers' names is ambiguous", () => {
    const m = findEntity("sales of demo traders", index);
    expect(m.status).toBe("ambiguous");
    if (m.status === "ambiguous") expect(m.candidates.map((c) => c.id)).toEqual(["c6", "c7"]);
    expect(findEntity("sales of demo traders pune", index)).toMatchObject({ status: "matched", entity: { id: "c7" } });
  });

  it("a leading 'The' does not hide a longer name that begins the same way", () => {
    expect(findEntity("sales of the studio demo", index).status).toBe("ambiguous");
    expect(findEntity("sales of the studio demo dei works", index).status).toBe("ambiguous");
  });

  it("similar but different names do not match each other", () => {
    expect(findEntity("kumar electricals", index)).toMatchObject({ status: "matched", entity: { id: "c10" } });
    expect(findEntity("kumaran electricals", index)).toMatchObject({ status: "matched", entity: { id: "c11" } });
  });

  it("an exact quoted name picks that one record", () => {
    expect(findEntity('"S.K.Trading Co" outstanding', index)).toMatchObject({ status: "matched", entity: { id: "c9" } });
    expect(findEntity('"Demo Traders" sales', index)).toMatchObject({ status: "matched", entity: { id: "c6" } });
  });

  it("misspellings are not matched", () => {
    expect(findEntity("sales of exmaple hardwars", index)).toEqual({ status: "none" });
  });
});

describe("suggestEntities — 'Did you mean' only", () => {
  it("suggests close spellings", () => {
    const s = suggestEntities("sales of exmaple hardwares this month", index);
    expect(s?.candidates.map((c) => c.id)).toEqual(["c1"]);
    expect(s?.mention).toContain("hardwares");
    expect(suggestEntities("tell me about demo wled products", index)?.candidates[0].id).toBe("c3");
  });

  it("suggests nothing for ordinary questions", () => {
    for (const q of ["total sales this financial year", "compare this month with last month", "monthly sales trend", "outstanding and overdue balances", "sales between 1/12/2026 and 10/12/2026", "customers with no orders in the last 90 days"]) {
      expect(suggestEntities(q, index), q).toBeNull();
    }
  });

  it("similarity is symmetric and bounded", () => {
    expect(similarity("abc", "abc")).toBe(1);
    expect(similarity("abcd", "abce")).toBeCloseTo(0.75);
    expect(similarity("", "abc")).toBe(0);
  });
});

describe("automatic match boundary — core name exact, differences only in approved legal suffixes", () => {
  // Fictional names only.
  const people = [
    { id: "a1", name: "Acme Fasteners Private Limited" },
    { id: "a2", name: "Zenith Bolts Co" },
    { id: "a3", name: "The Orbit Supplies" },
    { id: "a4", name: "Nova Steels" },
    { id: "a5", name: "Quartz Pipes LLP" },
  ];
  const idx = buildEntityIndex(people);
  const matchedId = (q: string) => {
    const m = findEntity(q, idx);
    return m.status === "matched" ? m.entity.id : null;
  };

  it("matches automatically when only approved legal suffixes are added, dropped or swapped", () => {
    expect(matchedId("sales of acme fasteners")).toBe("a1");
    expect(matchedId("sales of acme fasteners pvt ltd")).toBe("a1");
    expect(matchedId("sales of acme fasteners limited")).toBe("a1");
    expect(matchedId("sales of zenith bolts")).toBe("a2");
    expect(matchedId("sales of zenith bolts company")).toBe("a2");
    expect(matchedId("sales of zenith bolts pvt ltd")).toBe("a2");
    expect(matchedId("sales of quartz pipes")).toBe("a5");
    expect(matchedId("sales of quartz pipes inc")).toBe("a5");
  });

  it("spacing, dots and the M/s honorific are not spelling differences", () => {
    expect(matchedId("sales of a.c.m.e fasteners")).toBe("a1");
    expect(matchedId("sales of m/s nova steels")).toBe("a4");
    expect(matchedId("sales of NOVA  STEELS")).toBe("a4");
  });

  it("keeps the existing behaviour when only the legal suffix is misspelled (core exact)", () => {
    expect(matchedId("sales of acme fasteners privat limted")).toBe("a1");
    expect(matchedId("sales of zenith bolts copany")).toBe("a2");
  });

  it("never auto-matches a spelling difference in the core name, even with a correct suffix", () => {
    for (const q of [
      "sales of acme fastners pvt ltd",
      "sales of acmee fasteners private limited",
      "sales of zenith bolt co",
      "sales of zenit bolts company",
      "sales of nova steel",
      "sales of quarts pipes llp",
    ]) {
      expect(findEntity(q, idx).status, q).not.toBe("matched");
    }
    // …but the right customer is offered as a suggestion to confirm.
    expect(suggestEntities("sales of acme fastners pvt ltd", idx)?.candidates.map((c) => c.id)).toContain("a1");
  });

  it("never auto-matches when a word of the core name is missing", () => {
    expect(findEntity("sales of acme", idx).status).not.toBe("matched");
    expect(findEntity("sales of zenith", idx).status).not.toBe("matched");
  });

  it("a missing leading 'The' is not a legal suffix: confirmation required", () => {
    const m = findEntity("sales of orbit supplies", idx);
    expect(m).toMatchObject({ status: "ambiguous", partial: true });
    if (m.status === "ambiguous") expect(m.candidates.map((c) => c.id)).toEqual(["a3"]);
    expect(matchedId("sales of the orbit supplies")).toBe("a3");
  });

  it("no single-letter change in any core word is ever auto-matched", () => {
    for (const p of people) {
      const core = p.name.replace(/^The\s+/i, "").replace(/\s+(Private Limited|Co|LLP)$/i, "");
      for (let i = 0; i < core.length; i++) {
        if (!/[a-z]/i.test(core[i])) continue;
        const typo = core.slice(0, i) + (core[i].toLowerCase() === "q" ? "x" : "q") + core.slice(i + 1);
        const m = findEntity(`sales of ${typo}`, idx);
        expect(m.status === "matched" && m.entity.id === p.id, `${typo} → ${p.name}`).toBe(false);
      }
    }
  });
});
