import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SHEETS_READONLY_SCOPE } from "../../src/modules/sheets/google-sheets.client.js";

/*
 * Google Sheets (FMS Response, Account_Process, Customer_Database, …) must stay
 * READ-ONLY. This scans the source so a write path can't be added unnoticed.
 */
const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const files: string[] = [];
const walk = (p: string) => {
  for (const e of readdirSync(p)) {
    const full = join(p, e);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith(".ts")) files.push(full);
  }
};
walk(SRC);
const text = (f: string) => readFileSync(f, "utf8");
const rel = (f: string) => f.slice(SRC.length + 1).replace(/\\/g, "/");

describe("Google Sheets / FMS access is read-only", () => {
  it("no Sheets write endpoint or write scope is referenced anywhere in the source", () => {
    const offenders = files.filter((f) =>
      /:(batchUpdate|append|clear|batchClear)\b|values:batchUpdate|spreadsheets\.(values\.)?(update|append|clear|batchUpdate)|auth\/spreadsheets(?!\.readonly)\b|auth\/drive(?!\.readonly)\b/.test(text(f)),
    );
    expect(offenders.map(rel)).toEqual([]);
  });

  it("the Sheets client asks only for the read-only scope", () => {
    expect(SHEETS_READONLY_SCOPE).toBe("https://www.googleapis.com/auth/spreadsheets.readonly");
  });

  it("every HTTP request in the FMS and Sheets clients is a GET, except the Sheets OAuth token exchange", () => {
    const clientFiles = files.filter((f) => /[\\/]modules[\\/](fms|sheets)[\\/]/.test(f));
    expect(clientFiles.length).toBeGreaterThan(3);
    const nonGet: string[] = [];
    for (const f of clientFiles) {
      for (const m of text(f).matchAll(/method:\s*"([A-Z]+)"/g)) if (m[1] !== "GET") nonGet.push(`${rel(f)} ${m[1]}`);
    }
    expect(nonGet).toEqual(["modules/sheets/google-sheets.client.ts POST"]);
    // …and that one POST goes to the OAuth token endpoint, not to the Sheets API.
    const sheets = text(files.find((f) => rel(f) === "modules/sheets/google-sheets.client.ts")!);
    const post = sheets.slice(sheets.indexOf('method: "POST"') - 300, sheets.indexOf('method: "POST"'));
    expect(post).toMatch(/tokenUri|token_uri|TOKEN_URI/i);
    expect(post).not.toMatch(/SHEETS_API/);
  });

  it("the Apps Script web-app clients build their requests with fetch GET only", () => {
    for (const name of ["modules/fms/fms.client.ts", "modules/fms/fms-paged.client.ts"]) {
      const src = text(files.find((f) => rel(f) === name)!);
      const calls = [...src.matchAll(/\bfetch\(/g)].map((m) => src.slice(m.index!, m.index! + 160));
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c).toMatch(/method:\s*"GET"/);
    }
  });
});
