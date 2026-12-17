import type { DataFreshnessDTO, TodaySoFarDTO } from "./types.js";

/**
 * GET /api/dashboard/sales-growth/comparable — this month's completed days vs the same
 * days of last month (on 5 Dec: 1–4 Dec vs 1–4 Nov), in detail; today is shown separately. Every
 * figure comes from the synced FMS sales records: dated by Dispatched Date
 * (India time), cancelled bills excluded, negative adjustments already netted
 * into their original bill, rows the sync rejects not counted.
 *
 * Money is a whole-rupee string, like the rest of the dashboard.
 */

export interface ComparablePeriodSummaryDTO {
  /** Inclusive India calendar dates, "YYYY-MM-DD". */
  from: string;
  to: string;
  days: number;
  sales: string;
  orders: number;
  /** null with no orders. */
  averageOrderValue: string | null;
  averageDailySales: string;
  customers: number;
}

export interface ComparableDayDTO {
  /** Day of the month, 1-based. Previous-period fields are null past the end of a shorter last month. */
  day: number;
  currentDate: string;
  currentSales: string;
  currentOrders: number;
  previousDate: string | null;
  previousSales: string | null;
  previousOrders: number | null;
}

export interface SalesDayDTO {
  date: string;
  sales: string;
  orders: number;
}

export interface CustomerSegmentDTO {
  customers: number;
  orders: number;
  sales: string;
}

/** New = first-ever order falls in the period; repeat = had ordered before the period started. */
export interface NewVsRepeatDTO {
  current: { new: CustomerSegmentDTO; repeat: CustomerSegmentDTO };
  previous: { new: CustomerSegmentDTO; repeat: CustomerSegmentDTO };
}

export interface CustomerContributionDTO {
  accountId: string | null;
  name: string;
  currentSales: string;
  previousSales: string;
  change: string;
  currentOrders: number;
  previousOrders: number;
  /** Share of current-period sales, %. */
  shareOfCurrentPct: number;
  isNew: boolean;
}

export interface ProductQuantityDTO {
  unit: string | null;
  quantity: number;
}

/**
 * Products as written in the FMS "Product & Qty" column. A bill lists several
 * products under one Bill Amount with no per-product price, so a product's
 * exact rupee sales can't be known: `billValue` is the value of the bills that
 * include it (a multi-product bill counts under each product), and
 * `singleProductSales` is exact — bills containing only that product.
 */
export interface ProductContributionDTO {
  product: string;
  currentBills: number;
  previousBills: number;
  currentQuantity: ProductQuantityDTO[];
  previousQuantity: ProductQuantityDTO[];
  currentBillValue: string;
  previousBillValue: string;
  /** Share of current-period bills that include this product, %. */
  shareOfCurrentBillsPct: number;
  currentSingleProductSales: string;
}

export interface ComparablePeriodAnalysisDTO {
  generatedAt: string;
  saleDateBasis: string;
  dataFreshness: DataFreshnessDTO;
  current: ComparablePeriodSummaryDTO;
  previous: ComparablePeriodSummaryDTO;
  difference: string;
  /** null when the previous period had no sales. Two decimals. */
  growthPct: number | null;
  /** Today's sales so far — shown separately, never compared until the day ends. */
  today: TodaySoFarDTO;
  /** The current period runs to today, a day still in progress. */
  includesToday: boolean;
  days: ComparableDayDTO[];
  highestDay: { current: SalesDayDTO | null; previous: SalesDayDTO | null };
  lowestDay: { current: SalesDayDTO | null; previous: SalesDayDTO | null };
  newVsRepeat: NewVsRepeatDTO;
  customers: { rows: CustomerContributionDTO[]; total: number };
  products: {
    rows: ProductContributionDTO[];
    total: number;
    /** Bills in either period with no product text, or lines that don't read as "Product - Qty Unit". */
    billsWithoutProducts: number;
    unreadableLines: number;
  };
  /** Bill numbers that appear on more than one counted order in either period (different FMS rows; each is counted once). */
  repeatedBillNumbers: { billNo: string; orders: number; customers: string[] }[];
  warnings: string[];
}
