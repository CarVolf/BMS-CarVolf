import "server-only";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { delivery, gatePass, invoice, invoiceLine, job, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import { addJobEvent } from "../jobs/events";
import { financialYear } from "../../lib/numbering";
import { formatINR } from "@bms-carvolf/utils/format";
import { notify } from "../notifications/notify";
import { InvoiceError } from "./service";
import { inBranches, scopeOf, type RecordScope } from "../../server/db/record-scope";

/*
 * Issuing and voiding. An issued invoice is immutable: its number comes from the gap-free
 * series at issue, and corrections are void + reissue (the voided number is kept, never reused).
 * Runs in the caller's transaction and locks the invoice row.
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;
export type InvoiceRow = typeof invoice.$inferSelect;

/** Visit stages after the Job Card is completed (QC passed, or QC switched off): the only stages a job invoice can be issued in. */
const BILLABLE_STAGES = ["ready_for_delivery", "delivered"] as const;

/** Today's date in India as YYYY-MM-DD (due dates are calendar dates). */
export function todayIST(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export function balanceOf(inv: Pick<InvoiceRow, "total" | "amountPaid">): number {
  return inv.total - inv.amountPaid;
}

export function paymentStatusFor(total: number, paid: number): InvoiceRow["paymentStatus"] {
  if (paid <= 0) return "unpaid";
  return paid >= total ? "paid" : "partial";
}

/** Derived, not stored: issued, money still due, and the due date has passed. */
export function isOverdue(inv: Pick<InvoiceRow, "status" | "paymentStatus" | "dueDate">, today = todayIST()): boolean {
  return inv.status === "issued" && inv.paymentStatus !== "paid" && !!inv.dueDate && inv.dueDate < today;
}

/** One invoice is settled for handover when it is issued, and paid or marked Pay Later. A job's whole bill: delivery/release.ts. */
export function isSettled(inv: Pick<InvoiceRow, "status" | "paymentStatus" | "payLater"> | null | undefined): boolean {
  return !!inv && inv.status === "issued" && (inv.paymentStatus === "paid" || inv.payLater);
}

/** Locks the record for this change. `scope`: the caller's context (garage and branches) or a garage id (record-scope.ts). */
export async function lockInvoice(tx: Tx, scope: RecordScope, id: string): Promise<InvoiceRow> {
  const { garageId, branchIds } = scopeOf(scope);
  const [row] = await tx
    .select()
    .from(invoice)
    .where(and(eq(invoice.id, id), eq(invoice.garageId, garageId), inBranches(invoice.branchId, branchIds)))
    .for("update");
  if (!row) throw new InvoiceError("This invoice no longer exists.");
  return row;
}

/** A live job card of this visit has a part under warranty. */
async function hasWarrantyPart(tx: Tx, garageId: string, jobId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: workOrderLine.id })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .where(and(eq(workOrder.garageId, garageId), eq(workOrder.jobId, jobId), notInArray(workOrder.status, ["cancelled", "rwr"]), eq(workOrderLine.underWarranty, true)))
    .limit(1);
  return !!row;
}

/**
 * Issue a draft: allocates CVG001-0001 (CVG001/0001 for a payment memo), stamps the financial
 * year and issue time, and sets the due date (today unless one was set). Job invoices only
 * after QC pass. A ₹0 invoice is issued only for a job with parts under warranty, and counts as
 * paid, so the vehicle can be handed over.
 */
export async function issueInvoice(tx: Tx, ctx: Actor, id: string, opts: { dueDate?: string | null } = {}): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const inv = await lockInvoice(tx, ctx, id);
  if (inv.status !== "draft") throw new InvoiceError(inv.number ? `${inv.number} is already issued.` : "Only drafts can be issued.");
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(invoiceLine).where(eq(invoiceLine.invoiceId, id));
  if (n === 0) throw new InvoiceError("Add at least one line before issuing.");
  // Nothing to pay is right only when the job's parts were covered by warranty.
  const free = inv.total === 0 && !!inv.jobId && (await hasWarrantyPart(tx, g, inv.jobId));
  if (inv.total <= 0 && !free) throw new InvoiceError("The invoice total must be more than zero.");

  let jobNumber: string | null = null;
  if (inv.jobId) {
    const [j] = await tx.select({ stage: job.stage, jobNumber: job.jobNumber }).from(job).where(and(eq(job.id, inv.jobId), eq(job.garageId, g)));
    if (!j) throw new InvoiceError("The job for this invoice no longer exists.");
    if (!(BILLABLE_STAGES as readonly string[]).includes(j.stage)) throw new InvoiceError(`${j.jobNumber} isn't completed yet. Invoice it once its Job Card is completed.`);
    jobNumber = j.jobNumber;
  }

  const today = todayIST();
  const dueDate = opts.dueDate ?? inv.dueDate ?? today;
  if (dueDate < today) throw new InvoiceError("The due date can't be in the past.");
  const now = new Date();
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: inv.kind === "payment_memo" ? "payment_memo" : "invoice", date: now });
  await tx
    .update(invoice)
    .set({ status: "issued", number, financialYear: financialYear(now), issuedAt: now, issuedBy: ctx.user.id, dueDate, ...(free ? { paymentStatus: "paid" as const } : {}), updatedAt: sql`now()` })
    .where(and(eq(invoice.id, id), eq(invoice.garageId, ctx.garage.id)));
  if (inv.jobId) await addJobEvent(tx, ctx, inv.jobId, "invoice_issued", `Invoice ${number} issued for ${formatINR(inv.total / 100)}`, { invoiceId: id });
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "invoice",
    entityId: id,
    summary: `Issued ${number} to ${inv.customerName} for ${formatINR(inv.total / 100)}${jobNumber ? ` (${jobNumber})` : ""}`,
  });
  await notify(tx, ctx, {
    event: "invoice_raised",
    module: "invoices",
    branchId: inv.branchId,
    title: `Invoice ${number} issued`,
    body: `${inv.customerName} · ${formatINR(inv.total / 100)}${jobNumber ? ` · ${jobNumber}` : ""}`,
    entityType: "invoice",
    entityId: id,
  });
  return { number };
}

/**
 * Void an issued invoice (the number is kept). Blocked while payments are allocated to it;
 * refunds arrive in a later release. The job can then be invoiced again from a new draft.
 */
export async function voidInvoice(tx: Tx, ctx: Actor, id: string, reason: string) {
  const g = ctx.garage.id;
  // Lock order job → invoice → gate pass, the same order delivery uses, so a release at the
  // gate and a void can't deadlock or interleave.
  const [peek] = await tx.select({ jobId: invoice.jobId }).from(invoice).where(and(eq(invoice.id, id), eq(invoice.garageId, g)));
  if (peek?.jobId) await tx.select({ id: job.id }).from(job).where(and(eq(job.id, peek.jobId), eq(job.garageId, g))).for("update");
  const inv = await lockInvoice(tx, ctx, id);
  if (inv.status !== "issued") throw new InvoiceError("Only issued invoices can be voided.");
  if (inv.amountPaid > 0) throw new InvoiceError(`${inv.number} has ${formatINR(inv.amountPaid / 100)} paid against it; it can't be voided.`);
  const why = reason.trim();
  if (!why) throw new InvoiceError("Give a reason for voiding.");
  await tx.update(invoice).set({ status: "void", voidedAt: sql`now()`, voidReason: why, payLater: false, updatedAt: sql`now()` }).where(and(eq(invoice.id, id), eq(invoice.garageId, ctx.garage.id)));
  if (inv.jobId) {
    await addJobEvent(tx, ctx, inv.jobId, "invoice_voided", `Invoice ${inv.number} voided: ${why}`, { invoiceId: id });
    // The bill is no longer settled: an issued gate pass must not release the vehicle.
    const revoked = await tx
      .update(gatePass)
      .set({ revokedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(gatePass.garageId, g),
          isNull(gatePass.verifiedAt),
          isNull(gatePass.revokedAt),
          inArray(gatePass.deliveryId, tx.select({ id: delivery.id }).from(delivery).where(and(eq(delivery.jobId, inv.jobId), eq(delivery.garageId, g)))),
        ),
      )
      .returning({ number: gatePass.number });
    if (revoked.length) {
      await tx
        .update(delivery)
        .set({ status: "ready", updatedAt: sql`now()` })
        .where(and(eq(delivery.jobId, inv.jobId), eq(delivery.garageId, g), eq(delivery.status, "gate_pass_issued")));
      await addJobEvent(tx, ctx, inv.jobId, "gate_pass_revoked", `Gate pass ${revoked.map((r) => r.number).join(", ")} cancelled because ${inv.number} was voided`, { invoiceId: id });
    }
  }
  await logActivity(tx, ctx, { action: "void", entityType: "invoice", entityId: id, summary: `Voided ${inv.number}: ${why}`, before: { status: "issued" }, after: { status: "void" } });
}

/** Let the vehicle go with the balance kept in Outstanding until the due date. */
export async function setPayLater(tx: Tx, ctx: Actor, id: string, dueDate: string) {
  const inv = await lockInvoice(tx, ctx, id);
  if (inv.status !== "issued") throw new InvoiceError("Issue the invoice before allowing Pay Later.");
  if (inv.payer !== "customer") throw new InvoiceError(`${inv.number} is owed by the insurer, so Pay Later doesn't apply.`);
  if (balanceOf(inv) <= 0) throw new InvoiceError(`${inv.number} is already paid.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate < todayIST()) throw new InvoiceError("Choose a due date from today onwards.");
  await tx.update(invoice).set({ payLater: true, dueDate, updatedAt: sql`now()` }).where(and(eq(invoice.id, id), eq(invoice.garageId, ctx.garage.id)));
  const msg = `Pay Later on ${inv.number}: ${formatINR(balanceOf(inv) / 100)} due by ${dueDate}`;
  if (inv.jobId) await addJobEvent(tx, ctx, inv.jobId, "pay_later", msg, { invoiceId: id, dueDate });
  await logActivity(tx, ctx, { action: "approve", entityType: "invoice", entityId: id, summary: msg });
}
