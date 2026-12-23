import { z } from "zod";
import { positiveQty } from "../purchase-orders/schemas";
import { batchFields } from "./fields";

/* Batch number and expiry, as typed. Pure: shared by the forms and the actions. */

export const setBatchesSchema = z
  .object({ lines: z.array(z.object({ ...batchFields, quantity: positiveQty })).min(1).max(50, "Keep it to 50 batches.") })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.lines.forEach((l, i) => {
      const key = `${l.batchNo ?? ""}|${l.expiresOn ?? ""}`;
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["lines", i, "batchNo"], message: "This batch is already listed." });
      seen.add(key);
    });
  });
export type SetBatchesInput = z.input<typeof setBatchesSchema>;

/** Which batch a job card's part should come from, and why expired stock is allowed. */
export const lineBatchSchema = z.object({
  batchId: z.uuid().nullable(),
  expiredReason: z
    .string()
    .trim()
    .max(300, "Keep the reason under 300 characters.")
    .optional()
    .transform((v) => v || undefined),
});
export type LineBatchInput = z.input<typeof lineBatchSchema>;

/** Batches running out within this many days are pointed out. */
export const EXPIRY_ALERT_DAYS = 30;

export type BatchView = { id: string; batchNo: string | null; expiresOn: string | null; onHand: string; expired: boolean; soon: boolean };
export const batchLabel = (b: { batchNo: string | null; expiresOn: string | null }) => b.batchNo ?? (b.expiresOn ? "No number" : "Unnumbered");
