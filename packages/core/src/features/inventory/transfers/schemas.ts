import { z } from "zod";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { optionalText } from "../../../lib/validation";
import { positiveQty } from "../purchase-orders/schemas";

/* Branch transfer shapes shared by the screens and the actions. Pure: no server imports. */

export const TRANSFER_STATUSES = ["draft", "sent", "completed", "cancelled"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const transferSchema = z
  .object({
    fromBranchId: z.uuid("Choose the branch sending the parts."),
    toBranchId: z.uuid("Choose the branch receiving them."),
    note: optionalText(300),
    lines: z.array(z.object({ partId: z.uuid("Choose a part."), quantity: positiveQty })).min(1, "Add at least one part.").max(200, "Keep a transfer under 200 lines."),
    /** draft = Save as Draft; send = the goods leave now. */
    intent: z.enum(["draft", "send"]),
  })
  .superRefine((v, ctx) => {
    if (v.fromBranchId === v.toBranchId) ctx.addIssue({ code: "custom", path: ["toBranchId"], message: "Choose a different branch." });
    const seen = new Set<string>();
    v.lines.forEach((l, i) => {
      if (seen.has(l.partId)) ctx.addIssue({ code: "custom", path: ["lines", i, "partId"], message: "This part is already on the transfer." });
      seen.add(l.partId);
    });
  });
export type TransferInput = z.input<typeof transferSchema>;
export type TransferValues = z.output<typeof transferSchema>;

/** What can happen to goods on the road. */
export const SETTLE_KINDS = ["receive", "bring_back", "write_off"] as const;
export type SettleKind = (typeof SETTLE_KINDS)[number];

export const settleSchema = z
  .object({
    kind: z.enum(SETTLE_KINDS),
    reason: optionalText(300),
    lines: z
      .array(
        z.object({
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
  .refine((v) => v.kind !== "write_off" || (v.reason ?? "").length >= 3, { path: ["reason"], message: "Say what happened to them." });
export type SettleInput = z.input<typeof settleSchema>;
export type SettleValues = z.output<typeof settleSchema>;

type Settled = { quantity: string; received: string; returned: string; writtenOff: string };
/** Still on the road, in thousandths. */
export const inTransit = (l: Settled) => toMilli(l.quantity) - toMilli(l.received) - toMilli(l.returned) - toMilli(l.writtenOff);

/** Goods between branches with different GSTINs may need a tax invoice, so those transfers wait for an accountant's answer. */
export const sameGstin = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toUpperCase() === (b ?? "").trim().toUpperCase();
export const GSTIN_MESSAGE = "These branches have different GSTINs, so goods moving between them may need a tax invoice. Transfers between them aren't available yet.";
