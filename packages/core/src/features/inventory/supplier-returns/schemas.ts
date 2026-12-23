import { z } from "zod";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { optionalText } from "../../../lib/validation";

/* Supplier return shapes shared by the screens and the actions. Pure: no server imports. */

export const RETURN_REASONS = ["damaged", "faulty", "wrong_part", "not_needed", "other"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export const RETURN_REASON_LABELS: Record<ReturnReason, string> = {
  damaged: "Arrived Damaged",
  faulty: "Faulty",
  wrong_part: "Wrong Part Sent",
  not_needed: "Not Needed",
  other: "Other",
};
export const returnReasonLabel = (r: string) => RETURN_REASON_LABELS[r as ReturnReason] ?? r;

export const supplierReturnSchema = z
  .object({
    /** What the goods came in on: an order, or one Part In entry. */
    source: z.object({ kind: z.enum(["purchase_order", "part_in"]), id: z.uuid() }),
    reason: z.enum(RETURN_REASONS, "Choose a reason."),
    note: optionalText(300),
    lines: z
      .array(
        z.object({
          /** The order's line, or the Part In entry again. */
          lineId: z.uuid(),
          quantity: z
            .string()
            .trim()
            .transform((v) => v || "0")
            .refine((v) => /^\d{1,9}(\.\d{1,3})?$/.test(v), "Enter a quantity, up to 3 decimals.")
            .transform((v) => fromMilli(toMilli(v))),
        }),
      )
      .min(1)
      .max(200),
  })
  .refine((v) => v.reason !== "other" || Boolean(v.note), { path: ["note"], message: "Say why it is going back." });
export type SupplierReturnInput = z.input<typeof supplierReturnSchema>;
export type SupplierReturnValues = z.output<typeof supplierReturnSchema>;
