import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

let role: "ADMIN" | "MANAGER" | "SALES_USER" | null = null;
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ role, isAdmin: role === "ADMIN", isManager: role === "MANAGER", isSalesUser: role === "SALES_USER" }),
}));

const { ManagerOnly } = await import("@/components/layout/manager-only");

/** Stands in for a restricted panel: records whether it was ever rendered (i.e. whether its data hooks could run). */
let mounted = 0;
function RestrictedPanel() {
  mounted += 1;
  return <p>receivables panel</p>;
}

describe("ManagerOnly — restricted screens opened by direct URL", () => {
  beforeEach(() => {
    mounted = 0;
  });

  it.each(["ADMIN", "MANAGER"] as const)("%s sees the screen", (r) => {
    role = r;
    const html = renderToStaticMarkup(<ManagerOnly what="Overdue accounts"><RestrictedPanel /></ManagerOnly>);
    expect(html).toContain("receivables panel");
    expect(mounted).toBe(1);
  });

  it("SALES_USER gets a notice and the panel is never mounted (so it makes no API request)", () => {
    role = "SALES_USER";
    const html = renderToStaticMarkup(<ManagerOnly what="Overdue accounts"><RestrictedPanel /></ManagerOnly>);
    expect(html).toContain("Overdue accounts is available to managers and admins only.");
    expect(html).not.toContain("receivables panel");
    expect(mounted).toBe(0);
  });

  it("renders nothing while the signed-in user is still loading", () => {
    role = null;
    expect(renderToStaticMarkup(<ManagerOnly what="x"><RestrictedPanel /></ManagerOnly>)).toBe("");
    expect(mounted).toBe(0);
  });
});
