/* eslint-disable @typescript-eslint/no-explicit-any */
import type { MetricValue, DashboardOverviewDTO } from "@ai-sales/shared";
import { endOfIndiaToday, monthToDateWindows, toDataFreshness, toMonthToDateDTO, type SyncStatusInput } from "./month-to-date.js";
import { indiaDateKey } from "../../lib/india-date.js";
import { isMissingCustomerLabel } from "../fms/fms-order-sync.util.js";

/**
 * Narrow dependency interface (rather than the full PrismaClient) so unit
 * tests can pass a lightweight fake implementing just these methods.
 */
export interface DashboardPrismaDeps {
  salesRecord: {
    aggregate(args: any): Promise<any>;
    count(args: any): Promise<number>;
    findMany(args: any): Promise<any[]>;
    groupBy(args: any): Promise<any[]>;
  };
  companyTargetState: {
    count(args: any): Promise<number>;
  };
  product: {
    findUnique(args: any): Promise<{ id: string; name: string } | null>;
  };
}

function ok<T>(value: T): MetricValue<T> {
  return { status: "ok", value };
}

const insufficientData: MetricValue<never> = { status: "insufficient_data" };

export interface DashboardOverviewOptions {
  now?: Date;
  /** The FMS sync's state (fms-auto-sync.ts getFmsSyncStatus): last success, last failure, rows it couldn't import. */
  syncStatus?: SyncStatusInput | null;
}

export async function getDashboardOverview(prisma: DashboardPrismaDeps, companyId: string, options: DashboardOverviewOptions = {}): Promise<DashboardOverviewDTO> {
  const now = options.now ?? new Date();
  const where = { companyId, cancelledAt: null };
  // The comparison runs to the latest sale on file (never past today), so it is found first.
  const latestUpToToday = await prisma.salesRecord.aggregate({ where: { ...where, date: { lt: endOfIndiaToday(now) } }, _max: { date: true } });
  const latestDate = latestUpToToday._max?.date;
  const mtd = monthToDateWindows(now, latestDate ? indiaDateKey(new Date(latestDate)) : null);

  const [salesAggregate, totalCustomerRows, newCustomers, targetExpansionStateCount, topProductGroup, mtdCurrent, mtdPrevious, mtdToday] = await Promise.all([
    prisma.salesRecord.aggregate({ where, _sum: { orderValue: true }, _count: { _all: true }, _max: { date: true } }),
    prisma.salesRecord.findMany({ where, distinct: ["accountId", "customerName"], select: { accountId: true, customerName: true } }),
    prisma.salesRecord.count({ where: { ...where, isNewCustomer: true } }),
    prisma.companyTargetState.count({ where: { companyId } }),
    prisma.salesRecord.groupBy({
      by: ["productId"],
      where: { ...where, productId: { not: null } },
      _sum: { orderValue: true },
      orderBy: { _sum: { orderValue: "desc" } },
      take: 1,
    }),
    prisma.salesRecord.aggregate({ where: { ...where, date: mtd.currentRange }, _sum: { orderValue: true }, _count: { _all: true } }),
    prisma.salesRecord.aggregate({ where: { ...where, date: mtd.previousRange }, _sum: { orderValue: true }, _count: { _all: true } }),
    prisma.salesRecord.aggregate({ where: { ...where, date: mtd.todayRange }, _sum: { orderValue: true }, _count: { _all: true } }),
  ]);

  const totalOrders = salesAggregate._count._all;
  const hasSales = totalOrders > 0;

  const totalSalesValue = salesAggregate._sum.orderValue;
  const totalSales: MetricValue<string> = hasSales && totalSalesValue !== null ? ok(String(totalSalesValue)) : insufficientData;

  const totalOrdersMetric: MetricValue<number> = hasSales ? ok(totalOrders) : insufficientData;
  // One per customer account, so the same customer typed with different capitals or spacing counts once;
  // a bill counted under a blank-Customer-Name placeholder is not a customer.
  const customerKeys = new Set(
    totalCustomerRows
      .filter((r: { customerName: string }) => !isMissingCustomerLabel(r.customerName))
      .map((r: { accountId?: string | null; customerName: string }) => r.accountId ?? `name:${r.customerName.trim().toLowerCase()}`),
  );
  const totalCustomers: MetricValue<number> = hasSales ? ok(customerKeys.size) : insufficientData;
  const newCustomersMetric: MetricValue<number> = hasSales ? ok(newCustomers) : insufficientData;

  // A COUNT() is always fully known, even when it's zero — unlike the sales-
  // derived metrics above, a company with no target states yet has a real
  // answer ("0"), not an "insufficient data" one.
  const targetExpansionStateCountMetric: MetricValue<number> = ok(targetExpansionStateCount);

  let topProduct: DashboardOverviewDTO["topProduct"] = insufficientData;
  const topGroup = topProductGroup[0];
  if (hasSales && topGroup?.productId && topGroup._sum.orderValue !== null) {
    const product = await prisma.product.findUnique({ where: { id: topGroup.productId } });
    if (product) {
      topProduct = ok({
        productId: product.id,
        name: product.name,
        totalOrderValue: String(topGroup._sum.orderValue),
      });
    }
  }

  const averageOrderValue: MetricValue<string> =
    hasSales && totalSalesValue !== null ? ok((Number(totalSalesValue) / totalOrders).toFixed(2)) : insufficientData;

  return {
    totalSales,
    totalOrders: totalOrdersMetric,
    totalCustomers,
    newCustomers: newCustomersMetric,
    targetExpansionStateCount: targetExpansionStateCountMetric,
    topProduct,
    averageOrderValue,
    // Phase 1 has no lead/prospect data yet, so a real conversion rate
    // cannot be computed. Always insufficient_data — never invented.
    conversionRate: insufficientData,
    monthToDate: hasSales
      ? ok(
          toMonthToDateDTO(
            mtd,
            { sales: Number(mtdCurrent._sum.orderValue ?? 0), orders: mtdCurrent._count._all },
            { sales: Number(mtdPrevious._sum.orderValue ?? 0), orders: mtdPrevious._count._all },
            { sales: Number(mtdToday._sum.orderValue ?? 0), orders: mtdToday._count._all },
          ),
        )
      : insufficientData,
    dataFreshness: toDataFreshness(salesAggregate._max?.date ? new Date(salesAggregate._max.date) : null, options.syncStatus),
  };
}
