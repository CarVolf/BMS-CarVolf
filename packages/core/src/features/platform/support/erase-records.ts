import "server-only";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import type { Tx } from "../../../server/db/types";
import { estimate, invoice, invoiceLine, job, payment, paymentAllocation, purchaseOrder, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { adjustStock, lockStocks, releaseStock } from "../../../server/inventory/stock";
import { fromMilli, toMilli } from "../../../lib/quantity";

/*
 * Super Admin permanent delete of one garage record (support mode only; see erase-actions.ts).
 * Each function removes the record and what hangs off it, and puts stock straight:
 *   - Job Card: reserved parts go back to available; parts already fitted stay used.
 *   - Estimate: every version of that estimate number; a Job Card made from it stays.
 *   - Invoice: its lines and payment allocations; a payment that only paid this invoice goes
 *     too. An issued counter sale puts its parts back in stock.
 *   - Purchase Order: its lines. Goods already received stay in stock.
 * Callers pass a garage id they have already checked (tenant-scope: every query filters by it).
 */

export type EraseKind = "service_order" | "estimate" | "invoice" | "purchase_order";

export class EraseError extends Error {}

export type Erased = { number: string; label: string };

export async function eraseServiceOrder(tx: Tx, garageId: string, id: string, userId: string): Promise<Erased> {
  const [wo] = await tx
    .select({ id: workOrder.id, number: workOrder.number, branchId: job.branchId })
    .from(workOrder)
    .innerJoin(job, and(eq(job.id, workOrder.jobId), eq(job.garageId, garageId)))
    .where(and(eq(workOrder.id, id), eq(workOrder.garageId, garageId)))
    .for("update", { of: workOrder });
  if (!wo) throw new EraseError("This Job Card no longer exists.");
  const lines = await tx
    .select({ partId: workOrderLine.partId, reserved: workOrderLine.reservedQuantity })
    .from(workOrderLine)
    .where(eq(workOrderLine.workOrderId, wo.id));
  await lockStocks(tx, { garageId, branchId: wo.branchId }, lines.map((l) => l.partId));
  for (const l of lines) {
    if (l.partId && toMilli(l.reserved) > 0) await releaseStock(tx, { garageId, branchId: wo.branchId, partId: l.partId, userId }, l.reserved);
  }
  // Tasks, lines, recommendations and QC checks go with it (cascade); a PO raised for it is kept.
  await tx.delete(workOrder).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, garageId)));
  return { number: wo.number, label: "Job Card" };
}

export async function eraseEstimate(tx: Tx, garageId: string, id: string): Promise<Erased> {
  const [e] = await tx
    .select({ id: estimate.id, number: estimate.number, jobId: estimate.jobId })
    .from(estimate)
    .where(and(eq(estimate.id, id), eq(estimate.garageId, garageId)));
  if (!e) throw new EraseError("This estimate no longer exists.");
  // All versions of the number (v1, v2…); a draft without a number is just this row. Lines cascade.
  const where = e.number
    ? and(eq(estimate.garageId, garageId), eq(estimate.jobId, e.jobId), eq(estimate.number, e.number))
    : and(eq(estimate.garageId, garageId), eq(estimate.id, e.id));
  await tx.delete(estimate).where(where);
  return { number: e.number ?? "draft", label: "Estimate" };
}

export async function eraseInvoice(tx: Tx, garageId: string, id: string, userId: string): Promise<Erased> {
  const [inv] = await tx
    .select({ id: invoice.id, number: invoice.number, status: invoice.status, jobId: invoice.jobId, branchId: invoice.branchId, kind: invoice.kind })
    .from(invoice)
    .where(and(eq(invoice.id, id), eq(invoice.garageId, garageId)))
    .for("update");
  if (!inv) throw new EraseError("This invoice no longer exists.");

  // An issued counter sale took its parts out of the store: put them back.
  if (!inv.jobId && inv.status === "issued") {
    const parts = await tx
      .select({ partId: invoiceLine.partId, quantity: invoiceLine.quantity })
      .from(invoiceLine)
      .where(and(eq(invoiceLine.invoiceId, inv.id), eq(invoiceLine.kind, "part")));
    await lockStocks(tx, { garageId, branchId: inv.branchId }, parts.map((p) => p.partId), true);
    for (const p of parts) {
      if (!p.partId || toMilli(p.quantity) <= 0) continue;
      await adjustStock(
        tx,
        { garageId, branchId: inv.branchId, partId: p.partId, userId },
        { quantity: fromMilli(toMilli(p.quantity)), reason: "customer_return", refType: "invoice", refId: inv.id, note: `Deleted ${inv.number ?? "invoice"}` },
      );
    }
  }

  const paid = await tx.select({ paymentId: paymentAllocation.paymentId }).from(paymentAllocation).where(eq(paymentAllocation.invoiceId, inv.id));
  await tx.delete(paymentAllocation).where(eq(paymentAllocation.invoiceId, inv.id));
  const paymentIds = [...new Set(paid.map((p) => p.paymentId))];
  if (paymentIds.length) {
    // A payment that only paid this invoice is removed; one that also paid others stays.
    await tx
      .delete(payment)
      .where(
        and(
          eq(payment.garageId, garageId),
          inArray(payment.id, paymentIds),
          notExists(tx.select({ one: sql`1` }).from(paymentAllocation).where(eq(paymentAllocation.paymentId, payment.id))),
        ),
      );
  }
  await tx.delete(invoice).where(and(eq(invoice.id, inv.id), eq(invoice.garageId, garageId)));
  return { number: inv.number ?? "draft", label: inv.kind === "payment_memo" ? "Payment Memo" : "Invoice" };
}

export async function erasePurchaseOrder(tx: Tx, garageId: string, id: string): Promise<Erased> {
  const [po] = await tx
    .select({ id: purchaseOrder.id, number: purchaseOrder.number })
    .from(purchaseOrder)
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, garageId)));
  if (!po) throw new EraseError("This purchase order no longer exists.");
  // Lines cascade. Goods already received stay in stock (the ledger keeps the receipt).
  await tx.delete(purchaseOrder).where(and(eq(purchaseOrder.id, po.id), eq(purchaseOrder.garageId, garageId)));
  return { number: po.number, label: "Purchase Order" };
}

/** Look up the number shown in the confirm box (the user types it to delete). */
export async function recordNumber(tx: Tx, garageId: string, kind: EraseKind, id: string): Promise<string | null> {
  const row =
    kind === "service_order"
      ? (await tx.select({ n: workOrder.number }).from(workOrder).where(and(eq(workOrder.id, id), eq(workOrder.garageId, garageId))))[0]
      : kind === "estimate"
        ? (await tx.select({ n: estimate.number }).from(estimate).where(and(eq(estimate.id, id), eq(estimate.garageId, garageId))))[0]
        : kind === "invoice"
          ? (await tx.select({ n: invoice.number }).from(invoice).where(and(eq(invoice.id, id), eq(invoice.garageId, garageId))))[0]
          : (await tx.select({ n: purchaseOrder.number }).from(purchaseOrder).where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, garageId))))[0];
  return row ? (row.n ?? "DELETE") : null;
}
