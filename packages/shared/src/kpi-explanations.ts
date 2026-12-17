import type { ScoreMethod } from "./leads.js";

/** Every dashboard KPI card that can be explained (GET /api/dashboard/kpi-explanations/:kpi). */
export const KPI_KEYS = ["total-sales", "sales-growth", "month-to-date", "orders", "active-distributors", "products", "overdue-bills"] as const;
export type KpiKey = (typeof KPI_KEYS)[number];

export type KpiValueFormat = "currency" | "number" | "percent";
export type KpiCellFormat = KpiValueFormat | "text" | "date";

/** A KPI value. `value` is null when it can't be known from the data on file — never a guess. */
export interface KpiFigure {
  label: string;
  value: string | null;
  format: KpiValueFormat;
}

export type KpiDirection = "increased" | "decreased" | "unchanged" | "unknown";

export interface KpiCalculationStep {
  label: string;
  value: string;
  format: KpiCellFormat;
}

export interface KpiTableColumn {
  key: string;
  label: string;
  format: KpiCellFormat;
}

export interface KpiTableRow {
  cells: Record<string, string | number | null>;
  /** In-app drill-down link for this row, when one exists. */
  href: string | null;
}

/** Supporting data behind the explanation, shown as a table. `totalRows` can exceed `rows.length` when the list is capped. */
export interface KpiSupportingTable {
  id: string;
  title: string;
  description: string | null;
  columns: KpiTableColumn[];
  rows: KpiTableRow[];
  totalRows: number;
  emptyMessage: string;
}

export interface KpiExplanationNarrative {
  /** AI when the model's answer passed validation; RULE_BASED for the deterministic fallback. */
  method: ScoreMethod;
  summary: string;
  /** Hypotheses consistent with the facts — never presented as verified. */
  possibleReasons: string[];
  recommendations: string[];
}

export interface KpiExplanationDTO {
  kpi: KpiKey;
  title: string;
  generatedAt: string;
  /** When the underlying data was read (the FMS sheet's fetch time for overdue bills). */
  dataAsOf: string;
  /** What `current` is compared against, e.g. "Last 30 days vs the 30 days before". */
  comparisonLabel: string | null;
  current: KpiFigure;
  previous: KpiFigure;
  /** Set when `previous.value` is null: why no earlier value exists. */
  previousUnavailableReason: string | null;
  changePct: number | null;
  direction: KpiDirection;
  calculation: { formula: string; steps: KpiCalculationStep[] };
  /** Deterministic statements computed directly from the data. */
  verifiedFacts: string[];
  explanation: KpiExplanationNarrative;
  /** What the data cannot tell us — stated so the explanation is never read as more certain than it is. */
  evidenceGaps: string[];
  /** Data-completeness problems that affect this number (unfinished period, bills missing from the sync, ...). */
  warnings: string[];
  tables: KpiSupportingTable[];
  links: { label: string; href: string }[];
  dataSources: string[];
}
