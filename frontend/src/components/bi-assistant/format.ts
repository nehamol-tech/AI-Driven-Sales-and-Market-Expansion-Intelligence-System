/** Display formatting for assistant figures. Exact rupees (paise kept when present) — figures are never rounded into lakhs/crores silently. */
export type BiUnit = "INR" | "count" | "percent" | "days" | "text" | "date" | undefined;

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const num = new Intl.NumberFormat("en-IN");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatIndiaDay(key: string): string {
  const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return key;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d) + " IST";
}

export function formatValue(value: string | number | null | undefined, unit: BiUnit): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") {
    if (unit === "INR") return inr.format(value);
    if (unit === "percent") return `${value > 0 ? "" : ""}${value.toFixed(2)}%`;
    if (unit === "days") return `${num.format(value)} day${value === 1 ? "" : "s"}`;
    return num.format(value);
  }
  if (unit === "date") return /^\d{4}-\d{2}-\d{2}T/.test(value) ? formatTimestamp(value) : formatIndiaDay(value.slice(0, 10));
  return value;
}

export function formatAxisINR(v: number): string {
  if (Math.abs(v) >= 1e7) return `₹${(v / 1e7).toFixed(1)}Cr`;
  if (Math.abs(v) >= 1e5) return `₹${(v / 1e5).toFixed(1)}L`;
  if (Math.abs(v) >= 1e3) return `₹${(v / 1e3).toFixed(0)}K`;
  return `₹${v}`;
}
