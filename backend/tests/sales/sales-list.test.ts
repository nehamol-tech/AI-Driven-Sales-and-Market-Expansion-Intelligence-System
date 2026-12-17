import { describe, expect, it } from "vitest";
import { listSalesRecords } from "../../src/modules/sales/sales.service.js";

describe("listSalesRecords", () => {
  it("never lists cancelled or superseded bills, like every sales total", async () => {
    const wheres: unknown[] = [];
    const prisma = {
      salesRecord: {
        findMany: async (args: { where: unknown }) => {
          wheres.push(args.where);
          return [];
        },
        count: async (args: { where: unknown }) => {
          wheres.push(args.where);
          return 0;
        },
      },
    } as any;
    await listSalesRecords(prisma, "c1", { page: 1, pageSize: 20 } as any);
    expect(wheres).toHaveLength(2);
    for (const w of wheres) expect(w).toMatchObject({ companyId: "c1", cancelledAt: null });
  });
});
