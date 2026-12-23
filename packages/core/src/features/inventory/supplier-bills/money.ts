import { financialYear } from "../../../lib/numbering";
import type { DocumentTotals } from "../../../lib/money";
import { lineGross, poTotals } from "../purchase-orders/schemas";

/* Supplier bill sums and dates. Pure: shared by the form, the server and the statement. */

/** How far the printed total may be from what the lines come to: suppliers round each line, or the bill. ₹10. */
export const MAX_ROUND_OFF = 10_00;

export type BillLineAmounts = { quantity: string; unitCost: number; taxRate: number };

/** Totals of a bill. `printed` is the total on the supplier's paper; without it, the nearest rupee. */
export function billTotals(lines: BillLineAmounts[], interState: boolean, printed?: number | null): DocumentTotals {
  const t = poTotals(lines, interState);
  if (printed == null) return t;
  const exact = t.taxableAmount + t.taxTotal;
  return { ...t, total: printed, roundOff: printed - exact };
}

export const billLineTotal = (l: BillLineAmounts) => lineGross(l.quantity, l.unitCost);

/** "2026-12-23" + 30 → "2027-01-22". Calendar days, no clock involved. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

/** Due when the supplier's payment terms run out; with no terms, on the bill's own date. */
export const dueDateFor = (billDate: string, termsDays: number | null | undefined) => addDays(billDate, termsDays ?? 0);

export function billYear(billDate: string): string {
  const [y, m, d] = billDate.split("-").map(Number) as [number, number, number];
  return financialYear(new Date(y, m - 1, d));
}

type Settled = { total: number; amountPaid: number; amountCredited: number };
/** What is still owed on a posted bill. */
export const owedOn = (b: Settled) => b.total - b.amountPaid - b.amountCredited;

export const AGE_BUCKETS = ["not_due", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
export const AGE_LABELS: Record<AgeBucket, string> = { not_due: "Not Due", d1_30: "1–30 Days", d31_60: "31–60 Days", d61_90: "61–90 Days", d90_plus: "Over 90 Days" };

/** How overdue a bill is. One due today is not overdue yet. */
export function ageBucket(dueDate: string, today: string): AgeBucket {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return "not_due";
  if (late <= 30) return "d1_30";
  if (late <= 60) return "d31_60";
  return late <= 90 ? "d61_90" : "d90_plus";
}
