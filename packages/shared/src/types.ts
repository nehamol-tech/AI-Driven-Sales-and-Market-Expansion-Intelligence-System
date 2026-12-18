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
  /** How many rowNotices there are — set when the list itself is withheld (SALES_USER). */
  rowNoticeCount?: number;
  /** True when rowProblems/rowNotices were withheld for this user's role; the counts remain. */
  rowDetailsRestricted?: boolean;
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
    /** Set on unexpected (5xx) errors: quote it so the server-log entry can be found. Contains nothing else. */
    requestId?: string;
  };
}

/** GET /api/ai/status — whether answers can come from a real AI model at all. */
export interface AIStatusDTO {
  /** True only when OpenAI or Anthropic is configured with a key. */
  configured: boolean;
  provider: "openai" | "anthropic" | null;
  /** Why AI is unavailable (shown to users); null when configured. */
  reason: string | null;
  /** False unless sending business data to an external AI provider has been explicitly approved. */
  externalDataApproved: boolean;
}

// ---------------------------------------------------------------------------
// Business assistant (rule-based, read-only). Every figure carries its
// calculation, exact date range, sources and evidence. No AI is involved.
// ---------------------------------------------------------------------------

export interface BiDateRangeDTO {
  from: string; // India date, YYYY-MM-DD (inclusive)
  to: string; // India date, YYYY-MM-DD (inclusive)
  label: string;
}

export type BiSyncState = "fresh" | "stale" | "failed" | "unknown" | "live";

export interface BiSourceDTO {
  /** e.g. "Sales records (database, synced from the FMS Response sheet)" or "Account_Process sheet (read live)". */
  name: string;
  kind: "database" | "sheet";
  /** Last successful sync (database) or the time the sheet was actually read (sheet), ISO; null when unknown — never invented. */
  syncedAt: string | null;
  /** fresh / stale / failed / unknown for synced data; live for a sheet read at answer time. */
  syncState: BiSyncState;
  /** Plain-language status shown next to the source. */
  syncMessage: string;
  detail: string;
}

export interface BiFigureDTO {
  label: string;
  value: number | string | null;
  unit: "INR" | "count" | "percent" | "days" | "text" | "date";
}

export interface BiChartDTO {
  type: "bar" | "line";
  xKey: string;
  series: { key: string; label: string; unit: "INR" | "count" }[];
  data: Record<string, string | number | null>[];
}

export interface BiTableDTO {
  columns: { key: string; label: string; unit?: "INR" | "count" | "percent" | "days" | "text" | "date" }[];
  rows: Record<string, string | number | null>[];
  /** Optional per-row customer id for "ask about this customer" links. */
  rowAccountIds?: (string | null)[];
}

export interface BiEvidenceInfoDTO {
  kind: "sales_records" | "sheet_rows";
  total: number;
  description: string;
}

export interface BiClarificationDTO {
  prompt: string;
  options: { label: string; question: string }[];
}

/**
 * Which dates the stored sales records span, compared with the period(s) asked
 * about. Separate from source freshness (BiSourceDTO: when data was last synced)
 * and from text-parsing coverage (BiParseCoverageDTO). Computed from the
 * database on every answer — never assumed.
 */
export interface BiDataCoverageDTO {
  source: "sales_database";
  /** Earliest / latest sale date (India time, YYYY-MM-DD) among counted records; null when there are none. */
  firstDate: string | null;
  lastDate: string | null;
  periods: Array<{
    label: string;
    from: string;
    to: string;
    /**
     * within: the period lies inside the stored range.
     * starts_before_records: part of the period is before the first stored sale (that part has no data).
     * before_records: the whole period is before the first stored sale (no data, not zero sales).
     * after_latest_record: the whole period is after the latest stored sale (see source freshness).
     * no_records: no counted sales records exist at all.
     */
    status: "within" | "starts_before_records" | "before_records" | "after_latest_record" | "no_records";
  }>;
}

/** How much of a free-text field could be read (e.g. FMS "Product & Qty"). Reserved for product answers. */
export interface BiParseCoverageDTO {
  field: string;
  itemsTotal: number;
  itemsParsed: number;
}

export interface BiAnswerDTO {
  intent: string;
  /** Always RULE_BASED today — the assistant never calls an AI provider. */
  method: "RULE_BASED";
  answered: boolean;
  title: string;
  /** Plain sentences built only from the figures below. */
  summary: string[];
  figures: BiFigureDTO[];
  /** Step-by-step: what was counted, which filters, which formula. */
  calculation: string[];
  dateRanges: BiDateRangeDTO[];
  /** True when no period was named and the default (or the previous question's) period was used. */
  periodAssumed: boolean;
  sources: BiSourceDTO[];
  chart: BiChartDTO | null;
  table: BiTableDTO | null;
  evidence: BiEvidenceInfoDTO | null;
  notes: string[];
  clarification: BiClarificationDTO | null;
  /** Context carried into follow-ups (shown so the user can see what was assumed). */
  context: { customer: { id: string; name: string } | null; salesperson: string | null };
  /** Date coverage of the stored records for the period(s) asked about (period-based sales answers only). */
  dataCoverage?: BiDataCoverageDTO | null;
  /** Text-parsing coverage (reserved; not used by any current answer). */
  parseCoverage?: BiParseCoverageDTO | null;
  /** Plain statements of what this answer cannot show, derived from the coverage above. */
  limitations?: string[];
}

export interface BiMessageDTO {
  id: string;
  conversationId: string;
  question: string;
  answer: BiAnswerDTO;
  createdAt: string;
}

export interface BiConversationSummaryDTO {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface BiConversationDTO {
  id: string;
  title: string;
  messages: BiMessageDTO[];
}

export interface BiEvidencePageDTO {
  messageId: string;
  kind: "sales_records" | "sheet_rows";
  columns: { key: string; label: string; unit?: "INR" | "count" | "percent" | "days" | "text" | "date" }[];
  rows: Record<string, string | number | null>[];
  page: number;
  pageSize: number;
  total: number;
}

export interface BiBillDetailDTO {
  billNo: string;
  records: {
    id: string;
    date: string;
    customerName: string;
    accountId: string | null;
    orderValue: number;
    cancelled: boolean;
    orderTaken: string | null;
    dispatchedBy: string | null;
    dispatchedDate: string | null;
    productAndQty: string | null;
    sheetTimestamp: string | null;
  }[];
  source: BiSourceDTO;
}
