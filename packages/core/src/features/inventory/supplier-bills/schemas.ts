import { z } from "zod";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { optionalDate, optionalText, requiredText } from "../../../lib/validation";
import { parseRupees, PAYMENT_METHOD_OPTIONS, referenceError, type PaymentMethodKey } from "../../payments/schemas";
import { optionalUnitCost, positiveQty } from "../purchase-orders/schemas";
import { owedOn } from "./money";

/* Supplier bill shapes shared by the screens and the actions. Pure: no server imports. */

/** How a bill reads: what is stored (draft, posted, void) with what is still owed. */
export const BILL_STATES = {
  draft: { label: "Draft", tone: "neutral" },
  unpaid: { label: "Unpaid", tone: "info" },
  partial: { label: "Part Paid", tone: "warning" },
  overdue: { label: "Overdue", tone: "error" },
  paid: { label: "Paid", tone: "success" },
  void: { label: "Void", tone: "neutral" },
} as const;
export type BillState = keyof typeof BILL_STATES;
export const isBillState = (v: string | undefined): v is BillState => !!v && v in BILL_STATES;

export function billState(b: { status: "draft" | "posted" | "void"; dueDate: string; total: number; amountPaid: number; amountCredited: number }, today: string): BillState {
  if (b.status !== "posted") return b.status;
  if (owedOn(b) <= 0) return "paid";
  if (b.dueDate < today) return "overdue";
  return b.amountPaid + b.amountCredited > 0 ? "partial" : "unpaid";
}

const optionalId = z
  .string()
  .optional()
  .transform((v) => v || null)
  .pipe(z.uuid().nullable());

export const billLineSchema = z.object({
  /** What it was received on, when it came from the list of goods received. */
  purchaseOrderLineId: optionalId,
  stockMovementId: optionalId,
  description: requiredText("what it is for", 200),
  quantity: positiveQty,
  unitCost: optionalUnitCost.refine((v) => v !== null, "Enter the price."),
  taxRate: z
    .string()
    .trim()
    .refine((v) => /^\d{1,5}$/.test(v) && Number(v) <= 10_000, "Choose a GST rate.")
    .transform(Number),
});

export const supplierBillSchema = z.object({
  supplierId: z.uuid("Choose the supplier."),
  branchId: z.uuid("Choose the branch."),
  supplierBillNo: requiredText("the bill number", 60),
  billDate: z.iso.date("Choose the date on the bill."),
  dueDate: optionalDate,
  interState: z.boolean(),
  /** Printed on the bill, in rupees. Blank: the lines, to the nearest rupee. */
  total: optionalUnitCost,
  note: optionalText(500),
  lines: z.array(billLineSchema).min(1, "Add at least one line.").max(200, "Keep a bill under 200 lines."),
  intent: z.enum(["draft", "post"]),
});
export type SupplierBillInput = z.input<typeof supplierBillSchema>;
export type SupplierBillValues = z.output<typeof supplierBillSchema>;
export type BillLineInputValues = z.input<typeof billLineSchema>;

const METHODS = PAYMENT_METHOD_OPTIONS.map((o) => o.value) as [PaymentMethodKey, ...PaymentMethodKey[]];

export const supplierPaymentSchema = z
  .object({
    supplierId: z.uuid(),
    method: z.enum(METHODS, "Choose how you paid."),
    reference: optionalText(60),
    paidOn: z.iso.date("Choose the payment date."),
    note: optionalText(300),
    /** One per bill, in rupees; blank means nothing on that bill. */
    allocations: z
      .array(
        z.object({
          billId: z.uuid(),
          amount: z
            .string()
            .trim()
            .transform((v, ctx) => {
              if (!v) return 0;
              const paise = parseRupees(v);
              if (paise !== undefined) return paise;
              ctx.addIssue({ code: "custom", message: "Enter rupees, e.g. 450 or 450.50." });
              return z.NEVER;
            }),
        }),
      )
      .max(500),
  })
  .superRefine((v, ctx) => {
    const problem = referenceError(v.method, v.reference);
    if (problem) ctx.addIssue({ code: "custom", path: ["reference"], message: problem });
    if (!v.allocations.some((a) => a.amount > 0)) ctx.addIssue({ code: "custom", path: ["allocations"], message: "Enter an amount against at least one bill." });
  });
export type SupplierPaymentFormInput = z.input<typeof supplierPaymentSchema>;

export const reasonSchema = z.string().trim().min(3, "Give a reason.").max(300, "Keep the reason under 300 characters.");

/** Forgiving parse for the form's live total only; the server validates properly. */
export function previewBillLine(l: Partial<BillLineInputValues> | undefined) {
  const q = l?.quantity?.trim() ?? "";
  return {
    quantity: /^\d{1,9}(\.\d{1,3})?$/.test(q) ? fromMilli(toMilli(q)) : "0",
    unitCost: parseRupees(l?.unitCost ?? "") ?? 0,
    taxRate: Number(l?.taxRate) || 0,
  };
}
