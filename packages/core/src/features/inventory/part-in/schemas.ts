import { z } from "zod";
import { optionalUnitCost, positiveQty } from "../purchase-orders/schemas";
import { batchFields } from "../batches/fields";
import { STOCK_REASON_LABELS } from "../parts/schemas";

/*
 * Inventory → Part In: every part that came into stock at the branch (stock_movement rows with a
 * positive quantity), and parts received without a purchase order. Pure rules, shared by the page,
 * the form and the server action.
 */

/** Reasons that add stock, as the log's Source filter. */
export const PART_IN_REASONS = ["purchase_receipt", "opening", "customer_return", "returned_from_service", "transfer_in", "correction"] as const;
export type PartInReason = (typeof PART_IN_REASONS)[number];
export const PART_IN_REASON_LABELS: Record<PartInReason, string> = {
  ...STOCK_REASON_LABELS,
  correction: "Correction (Added)",
};

/** Period filter: last N days, or all time when none is chosen. */
export const PART_IN_PERIODS = [
  { value: "7", label: "Last 7 Days" },
  { value: "30", label: "Last 30 Days" },
  { value: "90", label: "Last 90 Days" },
] as const;

export type PartInFilters = { reason?: PartInReason; days?: number; q?: string };

export function parsePartInFilters(sp: Record<string, string | string[] | undefined>): PartInFilters {
  const get = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : (sp[k] as string | undefined));
  const reason = PART_IN_REASONS.find((r) => r === get("reason"));
  const period = PART_IN_PERIODS.find((p) => p.value === get("period"));
  return { reason, days: period ? Number(period.value) : undefined, q: get("q")?.trim().slice(0, 100) || undefined };
}

/** "Record Part In": parts received without a purchase order (walk-in purchase, local shop bill). */
export const recordPartInSchema = z.object({
  supplierId: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || undefined)
    .pipe(z.uuid("Choose a supplier from the list.").optional()),
  billNo: z
    .string()
    .trim()
    .max(40, "Keep the bill number under 40 characters.")
    .optional()
    .transform((v) => v || undefined),
  note: z
    .string()
    .trim()
    .max(200, "Keep the note under 200 characters.")
    .optional()
    .transform((v) => v || undefined),
  lines: z
    .array(z.object({ partId: z.uuid("Choose a part."), quantity: positiveQty, unitCost: optionalUnitCost, ...batchFields }))
    .min(1, "Add at least one part.")
    .max(50, "Record up to 50 parts at a time."),
});
export type RecordPartInInput = z.input<typeof recordPartInSchema>;

/** The movement note for a recorded part in: bill number and note, as the log shows them. */
export function partInNote(v: { billNo?: string; note?: string }): string | undefined {
  return [v.billNo ? `Bill ${v.billNo}` : null, v.note].filter(Boolean).join(" · ") || undefined;
}
