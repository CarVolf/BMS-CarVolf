import { z } from "zod";
import { positiveQty } from "../purchase-orders/schemas";

/* Reorder list shapes shared by the screen and the action. Pure: no server imports. */

/** Rows shown, and lines ordered, at once. A purchase order holds at most 200 lines. */
export const REORDER_LIMIT = 200;

export type ReorderRow = {
  partId: string;
  name: string;
  partNumber: string;
  category: string | null;
  unit: string;
  /** On hand less what job cards hold; null where the garage doesn't count stock. */
  available: string | null;
  /** On open orders, drafts included. */
  onOrder: string;
  /** What open job cards still wait for. */
  waiting: string;
  reorderLevel: string | null;
  /** What to order; null where stock isn't counted, so the person decides. */
  suggested: string | null;
  /** The last supplier it came from, else the default supplier; null when neither can be used. */
  supplierId: string | null;
  /** Paise, from the last receipt, else the part's purchase price. */
  lastCost: number | null;
};

export const reorderSchema = z.object({
  lines: z
    .array(
      z.object({
        partId: z.uuid(),
        supplierId: z.uuid("Choose a supplier."),
        quantity: positiveQty,
        /** On order when the list was opened: more than this now means someone ordered it meanwhile. */
        onOrder: z.string().regex(/^\d+(\.\d{1,3})?$/),
      }),
    )
    .min(1, "Tick at least one part.")
    .max(REORDER_LIMIT, `Order up to ${REORDER_LIMIT} parts at a time.`)
    .refine((ls) => new Set(ls.map((l) => l.partId)).size === ls.length, "A part is on the list twice."),
});
export type ReorderInput = z.input<typeof reorderSchema>;
export type ReorderValues = z.output<typeof reorderSchema>;
