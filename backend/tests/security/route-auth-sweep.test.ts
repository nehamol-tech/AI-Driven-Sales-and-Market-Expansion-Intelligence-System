import { describe, it, expect, vi } from "vitest";
import request from "supertest";

/*
 * Every /api route, discovered from the real Express app (not a hand-written
 * list), must refuse a request without a session — except the three public
 * auth routes. The database is mocked to throw, so a route that is
 * accidentally public fails loudly instead of returning data.
 */
vi.mock("../../src/lib/prisma.js", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("database touched by an unauthenticated request"); } }),
}));
vi.mock("../../src/modules/fms/fms-client.factory.js", () => ({
  isFmsConfigured: () => false,
  getFmsClient: () => null,
  getCachedFmsClient: () => null,
}));

const { createApp } = await import("../../src/app.js");
const app = createApp();

const PUBLIC = new Set(["GET /api/auth/bootstrap-status", "POST /api/auth/bootstrap", "POST /api/auth/login"]);

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  name: string;
  regexp: RegExp;
  handle: { stack?: Layer[] };
}

/** "/^\/api\/leads\/?(?=\/|$)/i" → "/api/leads" (static mount paths only, which is all this app uses). */
function mountPath(layer: Layer): string {
  const src = layer.regexp.source;
  if (src === "^\\/?(?=\\/|$)") return "";
  return src.replace(/^\^/, "").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/");
}

function collect(stack: Layer[], prefix: string, out: { method: string; path: string }[]) {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: prefix + layer.route.path });
    } else if (layer.name === "router" && layer.handle.stack) {
      collect(layer.handle.stack, prefix + mountPath(layer), out);
    }
  }
}

const routes: { method: string; path: string }[] = [];
collect((app as unknown as { _router: { stack: Layer[] } })._router.stack, "", routes);
const apiRoutes = routes.filter((r) => r.path.startsWith("/api/"));
const concrete = (path: string) => path.replace(/:(\w+)/g, "x1");

describe("route auth sweep", () => {
  it("discovers the whole API (guards against the sweep silently finding nothing)", () => {
    expect(apiRoutes.length).toBeGreaterThan(90);
    for (const p of ["/api/bi-assistant/ask", "/api/fms/data", "/api/leads/accounts", "/api/leads/prospects", "/api/dashboard/overview"]) {
      expect(apiRoutes.some((r) => r.path === p || r.path.startsWith(p))).toBe(true);
    }
  });

  it("only the three auth entry points are public", () => {
    for (const key of PUBLIC) expect(apiRoutes.some((r) => `${r.method} ${r.path}` === key)).toBe(true);
  });

  it.each(apiRoutes.filter((r) => !PUBLIC.has(`${r.method} ${r.path}`)).map((r) => [r.method, r.path] as const))(
    "%s %s → 401 without a session",
    async (method, path) => {
      const res = await (request(app) as unknown as Record<string, (u: string) => request.Test>)[method.toLowerCase()](concrete(path)).send({});
      expect(res.status).toBe(401);
    },
  );
});
