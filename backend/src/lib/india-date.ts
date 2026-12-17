/**
 * Calendar dates in India time (Asia/Kolkata, UTC+05:30, no DST). Sales are
 * dated by their India calendar day: FMS dates are India-local and stored as
 * India midnight (e.g. 1 Dec is 2026-11-30T18:30:00Z), so a UTC date or month
 * would put every 1st-of-the-month order in the previous month.
 */

const INDIA_OFFSET = "+05:30";
const MS_PER_DAY = 86_400_000;

const dateKeyFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });

/** India calendar date, "YYYY-MM-DD". */
export function indiaDateKey(date: Date): string {
  return dateKeyFormat.format(date);
}

/** India calendar month, "YYYY-MM". */
export function indiaMonthKey(date: Date): string {
  return indiaDateKey(date).slice(0, 7);
}

/** The instant an India calendar day ("YYYY-MM-DD") begins. */
export function indiaDayStart(dateKey: string): Date {
  return new Date(Date.parse(`${dateKey}T00:00:00${INDIA_OFFSET}`));
}

/** "YYYY-MM-DD" shifted by whole days. */
export function addDaysToKey(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** "YYYY-MM" shifted by whole months, across year boundaries. */
export function addMonthsToKey(monthKey: string, n: number): string {
  const [yearStr, monthStr] = monthKey.split("-");
  const zeroBasedMonth = Number(monthStr) - 1 + n;
  const year = Number(yearStr) + Math.floor(zeroBasedMonth / 12);
  const month = ((zeroBasedMonth % 12) + 12) % 12;
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

/** Number of days in a "YYYY-MM" month. */
export function daysInMonth(monthKey: string): number {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
