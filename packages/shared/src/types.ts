import type { Role } from "./roles.js";

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
  companyId: string;
  createdAt: string;
}

export interface CompanyDTO {
  id: string;
  name: string;
  industry: string;
  description: string | null;
  website: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  headquartersStateId: string | null;
  operatingStates: { stateId: string; stateName: string }[];
  targetStates: { stateId: string; stateName: string; notes: string | null }[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductDTO {
  id: string;
  companyId: string;
  name: string;
  sku: string;
  category: string | null;
  description: string | null;
  price: string;
  minOrderQty: number;
  availableQty: number;
  keywords: string[];
  isActive: boolean;
  targetIndustryIds: string[];
  targetBusinessTypeIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SalesRecordDTO {
  id: string;
  date: string;
  productId: string | null;
  productName: string | null;
  customerName: string;
  stateId: string | null;
  stateName: string | null;
  cityId: string | null;
  cityName: string | null;
  industryId: string | null;
  industryName: string | null;
  quantity: number;
  orderValue: string;
  salespersonId: string | null;
  salespersonName: string | null;
  isNewCustomer: boolean;
  source: "MANUAL" | "CSV_IMPORT" | "FMS_SYNC";
  createdAt: string;
  /** Phase 8: the Distributor this order is attributed to, if any — purely additive, powers distributor-expansion.service.ts's totalRevenue/orderCount. */
  distributorId?: string | null;
  distributorName?: string | null;
}

export interface StateDTO {
  id: string;
  name: string;
  code: string;
  region: string | null;
}

export interface CityDTO {
  id: string;
  name: string;
  stateId: string;
  tier: number | null;
}

export interface IndustryDTO {
  id: string;
  name: string;
  description: string | null;
}

export interface BusinessTypeDTO {
  id: string;
  name: string;
  description: string | null;
}

/**
 * Dashboard metrics: every field is either a real computed value or explicitly
 * "insufficient_data" — never a fabricated placeholder number.
 */
export type MetricValue<T> = { status: "ok"; value: T } | { status: "insufficient_data" };

export interface DashboardOverviewDTO {
  totalSales: MetricValue<string>;
  totalOrders: MetricValue<number>;
  totalCustomers: MetricValue<number>;
  newCustomers: MetricValue<number>;
  targetExpansionStateCount: MetricValue<number>;
  topProduct: MetricValue<{ productId: string; name: string; totalOrderValue: string }>;
  averageOrderValue: MetricValue<string>;
  conversionRate: MetricValue<number>;
  /** This month so far vs the same calendar dates of last month (India time): the main Sales Growth KPI. */
  monthToDate: MetricValue<MonthToDateSalesDTO>;
  dataFreshness: DataFreshnessDTO;
}

export interface SalesPeriodDTO {
  /** Inclusive India calendar dates, "YYYY-MM-DD". */
  from: string;
  to: string;
  sales: string;
  orders: number;
  /** Rounded rupees; null with no orders. */
  averageOrderValue: string | null;
}

export interface MonthToDateSalesDTO {
  current: SalesPeriodDTO;
  previous: SalesPeriodDTO;
  difference: string;
  /** null when the previous period had no sales (no base for a percentage). */
  growthPct: number | null;
  /** Days compared: the 1st of this month to the latest sale date (never past today). */
  dayCount: number;
  /** Differs from dayCount only when last month is shorter. */
  previousDayCount: number;
  /** The current period ends today, a day still in progress. */
  includesToday: boolean;
  /** Today's sales so far (part of the comparison only when includesToday). */
  today: TodaySoFarDTO;
}

export interface TodaySoFarDTO {
  date: string;
  sales: string;
  orders: number;
}

export interface DataFreshnessDTO {
  /** How a sale is dated across every sales KPI. */
  saleDateBasis: string;
  /** India calendar date of the most recent sale on file. */
  latestSaleDate: string | null;
  /** When the FMS → database sync last finished successfully in this server process (null: not since start, or auto-sync off). */
  lastFmsSyncAt: string | null;
  /** Set when the latest sync attempt failed (figures are then as of lastFmsSyncAt); null once a sync succeeds. */
  syncError: { at: string; message: string } | null;
  /** Sheet rows the last successful sync couldn't import, each with the bill number and reason. */
  rowsNotSynced: number;
  rowProblems: string[];
  /** Bills synced with something to complete in the sheet, e.g. a blank Customer Name (counted under a placeholder). */
  rowNotices: string[];
  /** The latest sync that changed stored sales (null if none since the server started). */
  lastImport: FmsImportDTO | null;
}

export interface FmsImportDTO {
  at: string;
  /** Bills newly imported by that sync. */
  inserted: number;
  /** Already-imported bills whose amount, date, customer or details changed. */
  updated: number;
  /** Bills cancelled (or superseded) by that sync. */
  cancelled: number;
  /** Bill Nos. newly imported (first 100). */
  insertedBills: string[];
}

/** GET /api/dashboard/sync-status — polled by every page to refresh its data after a sync changes it. */
export interface FmsSyncStatusDTO {
  lastSuccessAt: string | null;
  syncError: { at: string; message: string } | null;
  lastImport: FmsImportDTO | null;
  /** What the latest successful sync did (often nothing new). */
  lastRun: { inserted: number; updated: number; cancelled: number } | null;
}

export interface ApiErrorResponse {
  error: {
    message: string;
    details?: unknown;
  };
}
