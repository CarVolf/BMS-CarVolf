import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { branch, customer, invoice, payment, paymentAllocation } from "@bms-carvolf/database/schema";
import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import { addJobEvent } from "../jobs/events";
import { balanceOf, paymentStatusFor } from "../invoices/billing";
import { formatINR } from "@bms-carvolf/utils/format";
import { notify } from "../notifications/notify";
import { referenceError } from "./schemas";

/*
 * Money received from customers. One payment settles one or more issued invoices the customer owes via
 * payment_allocation; invoice.amount_paid and payment_status are caches updated in the same
 * transaction. R1 has no unallocated advances: allocations must add up to the amount.
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;
export type PaymentMethod = (typeof payment.method.enumValues)[number];

export class PaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentError";
  }
}

export const PAYMENT_METHODS: Record<PaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  net_banking: "Net Banking",
  wallet: "Wallet",
};


export type RecordPaymentInput = {
  customerId: string;
  /** Defaults to the first allocated invoice's branch. */
  branchId?: string | null;
  method: PaymentMethod;
  /** Paise. */
  amount: number;
  reference?: string | null;
  receivedAt?: Date | null;
  note?: string | null;
  allocations: { invoiceId: string; amount: number }[];
};

export async function recordPayment(tx: Tx, ctx: Actor, input: RecordPaymentInput): Promise<{ id: string; receiptNumber: string }> {
  const g = ctx.garage.id;
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new PaymentError("Enter an amount more than zero.");
  if (!(input.method in PAYMENT_METHODS)) throw new PaymentError("Choose how the customer paid.");
  const reference = input.reference?.trim() || null;
  const referenceIssue = referenceError(input.method, reference);
  if (referenceIssue) throw new PaymentError(referenceIssue);
  if (input.receivedAt && input.receivedAt.getTime() > Date.now() + 5 * 60_000) throw new PaymentError("The payment date can't be in the future.");
  if (input.allocations.length === 0) throw new PaymentError("Choose the invoice this payment is for.");

  const merged = new Map<string, number>();
  for (const a of input.allocations) {
    if (!Number.isInteger(a.amount) || a.amount <= 0) throw new PaymentError("Each invoice amount must be more than zero.");
    merged.set(a.invoiceId, (merged.get(a.invoiceId) ?? 0) + a.amount);
  }
  const allocated = [...merged.values()].reduce((s, v) => s + v, 0);
  if (allocated !== input.amount) throw new PaymentError(`The amounts against invoices (${formatINR(allocated / 100)}) must add up to ${formatINR(input.amount / 100)}.`);

  const [c] = await tx.select({ id: customer.id, name: customer.name }).from(customer).where(and(eq(customer.id, input.customerId), eq(customer.garageId, g)));
  if (!c) throw new PaymentError("Customer not found.");

  // Lock in a stable order so two desks settling overlapping invoices can't deadlock.
  const ids = [...merged.keys()].sort();
  const invoices = await tx
    .select()
    .from(invoice)
    .where(and(eq(invoice.garageId, g), inArray(invoice.id, ids)))
    .orderBy(invoice.id)
    .for("update");
  if (invoices.length !== ids.length) throw new PaymentError("An invoice on this payment no longer exists.");
  for (const inv of invoices) {
    if (inv.payer !== "customer") throw new PaymentError(`${inv.number ?? "That invoice"} is owed by the insurer, not ${c.name}.`);
    if (inv.customerId !== c.id) throw new PaymentError(`${inv.number ?? "That invoice"} belongs to another customer.`);
    if (inv.status !== "issued") throw new PaymentError(inv.status === "draft" ? "Issue the invoice before recording a payment." : `${inv.number} is void.`);
    const want = merged.get(inv.id)!;
    if (want > balanceOf(inv)) throw new PaymentError(`${inv.number} has only ${formatINR(balanceOf(inv) / 100)} due.`);
  }

  const branchId = input.branchId ?? invoices[0]!.branchId;
  const [b] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.id, branchId), eq(branch.garageId, g)));
  if (!b) throw new PaymentError("Branch not found.");

  const receivedAt = input.receivedAt ?? new Date();
  const receiptNumber = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "receipt", date: receivedAt });
  const [p] = await tx
    .insert(payment)
    .values({
      garageId: g,
      branchId: b.id,
      customerId: c.id,
      receiptNumber,
      method: input.method,
      amount: input.amount,
      reference,
      receivedAt,
      receivedBy: ctx.user.id,
      note: input.note?.trim() || null,
    })
    .returning({ id: payment.id });
  await tx.insert(paymentAllocation).values(invoices.map((inv) => ({ paymentId: p!.id, invoiceId: inv.id, amount: merged.get(inv.id)! })));

  for (const inv of invoices) {
    const paid = inv.amountPaid + merged.get(inv.id)!;
    const status = paymentStatusFor(inv.total, paid);
    await tx
      .update(invoice)
      .set({ amountPaid: paid, paymentStatus: status, payLater: status === "paid" ? false : inv.payLater, updatedAt: sql`now()` })
      .where(and(eq(invoice.id, inv.id), eq(invoice.garageId, ctx.garage.id)));
    if (inv.jobId) {
      await addJobEvent(tx, ctx, inv.jobId, "payment_received", `${formatINR(merged.get(inv.id)! / 100)} received by ${PAYMENT_METHODS[input.method]} on ${inv.number} (${receiptNumber})`, {
        paymentId: p!.id,
        invoiceId: inv.id,
      });
    }
  }
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "payment",
    entityId: p!.id,
    summary: `Received ${formatINR(input.amount / 100)} from ${c.name} by ${PAYMENT_METHODS[input.method]} (${receiptNumber}) against ${invoices.map((i) => i.number).join(", ")}`,
  });
  await notify(tx, ctx, {
    event: "payment_received",
    module: "payments",
    branchId: b.id,
    title: `${formatINR(input.amount / 100)} received from ${c.name}`,
    body: `${receiptNumber} · ${PAYMENT_METHODS[input.method]} · ${invoices.map((i) => i.number).join(", ")}`,
    entityType: "payment",
    entityId: p!.id,
  });
  return { id: p!.id, receiptNumber };
}
