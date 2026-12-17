import { describe, expect, it, vi } from "vitest";
import { deleteSalesRecord, updateSalesRecord } from "../../src/modules/sales/sales.service.js";

const existing = (source: string) => ({
  id: "r1",
  companyId: "c1",
  source,
  date: new Date("2026-12-04T18:30:00.000Z"), // FMS bills are stored at India midnight (5 Dec IST)
  customerName: "Example Hardwares",
  orderValue: "7316.00",
});

function fakePrisma(source: string) {
  const update = vi.fn(async () => ({ ...existing(source), product: null, state: null, city: null, industry: null, salesperson: null, distributor: null, quantity: 1, isNewCustomer: false, createdAt: new Date(), updatedAt: new Date() }));
  const del = vi.fn(async () => ({}));
  const prisma = { salesRecord: { findFirst: async () => existing(source), update, delete: del } } as any;
  return { prisma, update, del };
}

describe("FMS-synced bills keep the sheet's date, customer and amount", () => {
  it.each([
    ["orderValue", { orderValue: 9999 }],
    ["customerName", { customerName: "Someone Else" }],
    ["date", { date: new Date("2026-12-06T00:00:00.000Z") }],
    ["date", { date: "2026-12-04" }],
  ])("refuses to change %s of an FMS bill", async (field, input) => {
    const { prisma, update } = fakePrisma("FMS_SYNC");
    await expect(updateSalesRecord(prisma, "c1", "r1", input as any)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(field) });
    expect(update).not.toHaveBeenCalled();
  });

  it("allows saving the edit form unchanged plus details the sheet doesn't hold", async () => {
    const { prisma, update } = fakePrisma("FMS_SYNC");
    await updateSalesRecord(prisma, "c1", "r1", {
      date: new Date("2026-12-05"), // the form sends the India day as YYYY-MM-DD
      customerName: "Example Hardwares",
      orderValue: 7316,
      stateId: "s1",
    } as any);
    expect(update).toHaveBeenCalledOnce();
  });

  it("refuses to delete an FMS bill (the next sync would re-import it)", async () => {
    const { prisma, del } = fakePrisma("FMS_SYNC");
    await expect(deleteSalesRecord(prisma, "c1", "r1")).rejects.toMatchObject({ statusCode: 409 });
    expect(del).not.toHaveBeenCalled();
  });

  it("leaves manual and CSV records fully editable and deletable", async () => {
    for (const source of ["MANUAL", "CSV_IMPORT"]) {
      const { prisma, update, del } = fakePrisma(source);
      await updateSalesRecord(prisma, "c1", "r1", { orderValue: 1, customerName: "X" } as any);
      await deleteSalesRecord(prisma, "c1", "r1");
      expect(update).toHaveBeenCalledOnce();
      expect(del).toHaveBeenCalledOnce();
    }
  });
});
