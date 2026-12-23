
import { z } from "zod";
import { documentTotals, rupeesToPaise, type DocumentTotals } from "../../../lib/money";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { optionalDate, optionalText } from "../../../lib/validation";

/*
 * Purchase order shapes shared by the form (client), the actions and the service (server).
 * Pure: no server imports.
 */

export const PO_STATUSES = ["draft", "pending", "partially_received", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** Placed but not received in full. */
export const RECEIVABLE_STATUSES = ["pending", "partially_received"] as const satisfies readonly PoStatus[];
/** Still open: counts against a supplier and in "Open POs". */
export const OPEN_STATUSES = ["draft", "pending", "partially_received"] as const satisfies readonly PoStatus[];

/** Decimal quantity as typed: up to 3 decimals, more than zero. */
export const positiveQty = z
  .string()
  .trim()
  .refine((v) => /^\d+(\.\d{1,3})?$/.test(v) && toMilli(v) > 0, "Enter a quantity above 0 (up to 3 decimals).")
  .transform((v) => fromMilli(toMilli(v)));

/** Rupees as typed; blank = no price yet (the supplier fills it in). */
export const optionalUnitCost = z
  .string()
  .trim()
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    const n = Number(v.replace(/[₹,\s]/g, ""));
    if (!/^\d+(\.\d{1,2})?$/.test(v.replace(/[₹,\s]/g, "")) || !Number.isFinite(n)) {
      ctx.addIssue({ code: "custom", message: "Enter rupees, e.g. 450 or 450.50." });
      return z.NEVER;
    }
    return rupeesToPaise(n);
  });

const taxRateBp = z
  .string()
  .trim()
  .refine((v) => /^\d{1,4}$/.test(v) && Number(v) <= 10_000, "Choose a GST rate.")
  .transform(Number);

export const poLineSchema = z.object({
  partId: z.uuid("Choose a part."),
  quantity: positiveQty,
  unitCost: optionalUnitCost,
  taxRate: taxRateBp,
});

export const purchaseOrderSchema = z
  .object({
    /** Optional: blank = no supplier yet. */
    supplierId: z
      .union([z.uuid("Choose a supplier from the list."), z.literal("")])
      .optional()
      .transform((v) => v || null),
    branchId: z.uuid("Choose the branch to deliver to."),
    expectedDate: optionalDate,
    paymentTermsDays: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? Number(v) : undefined))
      .pipe(z.number().int().min(0).max(365).optional()),
    notes: optionalText(1000),
    lines: z.array(poLineSchema).min(1, "Add at least one part.").max(200, "Keep a purchase order under 200 lines."),
    /** draft = Save as Draft; place = Place Order (status pending). */
    intent: z.enum(["draft", "place"]),
  })
  .superRefine((v, ctx) => {
    const seen = new Map<string, number>();
    v.lines.forEach((l, i) => {
      if (seen.has(l.partId)) ctx.addIssue({ code: "custom", path: ["lines", i, "partId"], message: "This part is already on the order. Change that line's quantity instead." });
      else seen.set(l.partId, i);
    });
  });

export type PurchaseOrderInput = z.input<typeof purchaseOrderSchema>;
export type PurchaseOrderValues = z.output<typeof purchaseOrderSchema>;
export type PoLineInput = z.input<typeof poLineSchema>;

export const receiveSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: z.uuid(),
        quantity: z
          .string()
          .trim()
          .transform((v) => v || "0")
          .refine((v) => /^\d+(\.\d{1,3})?$/.test(v), "Enter a quantity (up to 3 decimals).")
          .transform((v) => fromMilli(toMilli(v))),
        unitCost: optionalUnitCost,
      }),
    )
    .min(1),
});

export type ReceiveInput = z.input<typeof receiveSchema>;

/** Line amount and document totals, in integer paise. A blank unit cost counts as 0. */
export function lineGross(quantity: string, unitCost: number | null | undefined): number {
  // quantity in thousandths × paise is an exact integer; round once to the paisa.
  return Math.round((toMilli(quantity) * (unitCost ?? 0)) / 1000);
}

export function poTotals(lines: { quantity: string; unitCost: number | null | undefined; taxRate: number }[], interState = false): DocumentTotals {
  return documentTotals(
    lines.map((l) => ({ quantity: 1, unitPrice: lineGross(l.quantity, l.unitCost), taxRate: l.taxRate })),
    interState,
  );
}

/** Supplier and branch GSTINs in different states → IGST. Unknown either side → CGST + SGST. */
export function isInterState(supplierGstin: string | null | undefined, branchGstin: string | null | undefined): boolean {
  if (!supplierGstin || !branchGstin) return false;
  return supplierGstin.slice(0, 2) !== branchGstin.slice(0, 2);
}

/** Status after a receipt: every line in full → received; anything in → partially received. */
export function statusAfterReceipt(lines: { quantityOrdered: string; quantityReceived: string }[]): "pending" | "partially_received" | "received" {
  const all = lines.every((l) => toMilli(l.quantityReceived) >= toMilli(l.quantityOrdered));
  if (all && lines.length > 0) return "received";
  return lines.some((l) => toMilli(l.quantityReceived) > 0) ? "partially_received" : "pending";
}

export function remainingQty(l: { quantityOrdered: string; quantityReceived: string }): string {
  return fromMilli(Math.max(toMilli(l.quantityOrdered) - toMilli(l.quantityReceived), 0));
}

/**
 * Quantity for a "Reorder" link: top up to the max level, else to twice the reorder level,
 * never less than 1. Stock below zero (force-closed job cards) is made up as well. All maths
 * in thousandths.
 */
export function suggestReorderQty(p: { available?: string | null; reorderLevel?: string | null; maxLevel?: string | null }): string {
  const available = p.available ? toMilli(p.available) : 0;
  const target = p.maxLevel && toMilli(p.maxLevel) > 0 ? toMilli(p.maxLevel) : p.reorderLevel && toMilli(p.reorderLevel) > 0 ? toMilli(p.reorderLevel) * 2 : 0;
  return fromMilli(Math.max(target - available, 1000));
}

/** Paise → the rupee string the form edits ("450.5" → "450.50"). */
export function paiseToInput(paise: number | null | undefined): string {
  if (paise == null) return "";
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}
