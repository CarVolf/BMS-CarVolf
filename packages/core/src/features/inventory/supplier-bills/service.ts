import "server-only";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { branch, part, purchaseOrder, purchaseOrderLine, stockMovement, supplier, supplierBill, supplierBillLine, supplierCreditAllocation, supplierPayment, supplierPaymentAllocation, supplierReturn } from "@bms-carvolf/database/schema";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { formatINR } from "@bms-carvolf/utils/format";
import type { Tx } from "../../../server/db/types";
import type { GarageContext } from "../../../server/auth/session";
import { logActivity } from "../../../server/audit";
import { allocateNumber } from "../../../server/db/sequence";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { lockParts } from "../../../server/inventory/stock";
import { todayIST } from "../../invoices/billing";
import { PAYMENT_METHODS, type PaymentMethod } from "../../payments/service";
import { referenceError } from "../../payments/schemas";
import { billTotals, billYear, dueDateFor, MAX_ROUND_OFF, owedOn } from "./money";

/*
 * What suppliers charge, and paying them. A bill is a draft until it is posted; a posted bill is owed,
 * and is voided rather than edited. Bills never move stock.
 *
 * What is owed is total − amount_paid − amount_credited. Both amounts change only here, under a lock on
 * the bill, together with the allocation rows they add up. Lock order: payment or return first, then
 * bills in id order.
 */

export type BillActor = Pick<GarageContext, "user" | "garage" | "staff" | "branches">;
type Bill = typeof supplierBill.$inferSelect;

export class SupplierBillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupplierBillError";
  }
}

const rupees = (paise: number) => formatINR(paise / 100);
const label = (b: Pick<Bill, "number" | "supplierBillNo">) => b.number ?? `Bill ${b.supplierBillNo}`;
const worksAt = (ctx: BillActor, branchId: string) => ctx.branches.some((b) => b.id === branchId && branchAllows(b, "inventory"));

async function lockBill(tx: Tx, ctx: BillActor, id: string): Promise<Bill> {
  const [b] = await tx.select().from(supplierBill).where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, ctx.garage.id))).for("update");
  if (!b) throw new SupplierBillError("This bill no longer exists.");
  if (!worksAt(ctx, b.branchId)) throw new SupplierBillError("This bill is for a branch you don't work at.");
  return b;
}

/** Posted bills of one supplier, locked in id order so two people settling the same ones wait their turn. */
async function lockPosted(tx: Tx, ctx: BillActor, supplierId: string, ids: string[]): Promise<Bill[]> {
  const bills = await tx
    .select()
    .from(supplierBill)
    .where(and(eq(supplierBill.garageId, ctx.garage.id), inArray(supplierBill.id, ids)))
    .orderBy(supplierBill.id)
    .for("update");
  if (bills.length !== ids.length) throw new SupplierBillError("A bill on this payment no longer exists.");
  for (const b of bills) {
    if (b.supplierId !== supplierId) throw new SupplierBillError(`${label(b)} is from another supplier.`);
    if (!worksAt(ctx, b.branchId)) throw new SupplierBillError(`${label(b)} is for a branch you don't work at.`);
    if (b.status !== "posted") throw new SupplierBillError(b.status === "draft" ? `${label(b)} is a draft. Post it before settling it.` : `${label(b)} is void.`);
  }
  return bills;
}

export type BillLineInput = {
  partId?: string | null;
  purchaseOrderLineId?: string | null;
  stockMovementId?: string | null;
  description: string;
  quantity: string;
  /** Paise, before GST. */
  unitCost: number;
  /** Basis points. */
  taxRate: number;
};
export type SaveBillInput = {
  supplierId: string;
  branchId: string;
  supplierBillNo: string;
  billDate: string;
  /** Empty: from the supplier's payment terms. */
  dueDate?: string | null;
  interState: boolean;
  /** The total printed on the bill, in paise. Empty: the lines, to the nearest rupee. */
  total?: number | null;
  note?: string | null;
  lines: BillLineInput[];
};

/** Lines must point at this garage's parts, and at goods that came from this supplier to this branch. */
async function checkLines(tx: Tx, garageId: string, input: SaveBillInput): Promise<(BillLineInput & { partId: string | null })[]> {
  const ids = (pick: (l: BillLineInput) => string | null | undefined) => [...new Set(input.lines.map(pick).filter((x): x is string => !!x))];
  const [partIds, poLineIds, moveIds] = [ids((l) => l.partId), ids((l) => l.purchaseOrderLineId), ids((l) => l.stockMovementId)];
  const parts = partIds.length ? await tx.select({ id: part.id }).from(part).where(and(eq(part.garageId, garageId), inArray(part.id, partIds))) : [];
  const poLines = poLineIds.length
    ? await tx
        .select({ id: purchaseOrderLine.id, partId: purchaseOrderLine.partId })
        .from(purchaseOrderLine)
        .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
        .where(and(eq(purchaseOrder.garageId, garageId), eq(purchaseOrder.supplierId, input.supplierId), eq(purchaseOrder.branchId, input.branchId), inArray(purchaseOrderLine.id, poLineIds)))
    : [];
  const moves = moveIds.length
    ? await tx
        .select({ id: stockMovement.id, partId: stockMovement.partId })
        .from(stockMovement)
        .where(and(eq(stockMovement.garageId, garageId), eq(stockMovement.branchId, input.branchId), eq(stockMovement.reason, "purchase_receipt"), eq(stockMovement.refType, "supplier"), eq(stockMovement.refId, input.supplierId), inArray(stockMovement.id, moveIds)))
    : [];
  await lockParts(tx, garageId, [...partIds, ...poLines.map((l) => l.partId), ...moves.map((m) => m.partId)]);
  const known = new Set(parts.map((p) => p.id));
  const source = new Map([...poLines, ...moves].map((s) => [s.id, s.partId]));
  const used = new Set<string>();
  return input.lines.map((l) => {
    const description = l.description.trim();
    if (!description) throw new SupplierBillError("Say what each line is for.");
    let q = 0;
    try {
      q = toMilli(l.quantity);
    } catch {
      /* said below */
    }
    if (q <= 0) throw new SupplierBillError(`Enter a quantity for ${description}.`);
    if (!Number.isInteger(l.unitCost) || l.unitCost < 0) throw new SupplierBillError(`Enter the price of ${description}.`);
    if (!Number.isInteger(l.taxRate) || l.taxRate < 0 || l.taxRate > 10_000) throw new SupplierBillError(`Choose the GST rate of ${description}.`);
    if (l.purchaseOrderLineId && l.stockMovementId) throw new SupplierBillError(`${description} can match an order or a Part In, not both.`);
    const from = l.purchaseOrderLineId ?? l.stockMovementId ?? null;
    if (from) {
      const partId = source.get(from);
      if (!partId) throw new SupplierBillError(`${description} wasn't received from this supplier at this branch.`);
      if (used.has(from)) throw new SupplierBillError(`${description} is on this bill twice.`);
      used.add(from);
      return { ...l, description, quantity: fromMilli(q), partId };
    }
    if (l.partId && !known.has(l.partId)) throw new SupplierBillError(`${description} isn't in the parts catalogue any more.`);
    return { ...l, description, quantity: fromMilli(q), partId: l.partId ?? null };
  });
}

const isDuplicate = (err: unknown) => {
  const e = err as { constraint?: string; cause?: { constraint?: string } };
  return (e?.constraint ?? e?.cause?.constraint) === "supplier_bill_no_uq";
};

/** Create a draft bill, or save changes to one. */
export async function saveSupplierBill(tx: Tx, ctx: BillActor, billId: string | null, input: SaveBillInput): Promise<{ id: string; total: number }> {
  const g = ctx.garage.id;
  const existing = billId ? await lockBill(tx, ctx, billId) : null;
  if (existing && existing.status !== "draft") throw new SupplierBillError(`${label(existing)} is ${existing.status}, so it can't change. Void it and enter it again.`);
  if (!worksAt(ctx, input.branchId)) throw new SupplierBillError("Choose a branch you work at.");
  const [sup] = await tx
    .select({ name: supplier.name, terms: supplier.paymentTermsDays })
    .from(supplier)
    .where(and(eq(supplier.id, input.supplierId), eq(supplier.garageId, g), isNull(supplier.deletedAt)));
  if (!sup) throw new SupplierBillError("Choose the supplier.");

  const supplierBillNo = input.supplierBillNo.trim();
  if (!supplierBillNo) throw new SupplierBillError("Enter the bill number printed on the supplier's bill.");
  if (input.billDate > todayIST()) throw new SupplierBillError("The bill date can't be in the future.");
  const dueDate = input.dueDate || dueDateFor(input.billDate, sup.terms);
  if (dueDate < input.billDate) throw new SupplierBillError("The due date can't be before the bill date.");
  if (input.lines.length === 0) throw new SupplierBillError("Add at least one line.");
  const lines = await checkLines(tx, g, input);
  if (input.total != null && (!Number.isInteger(input.total) || input.total < 0)) throw new SupplierBillError("Enter the bill's total.");
  const t = billTotals(lines, input.interState, input.total);
  if (Math.abs(t.roundOff) > MAX_ROUND_OFF) throw new SupplierBillError(`The lines come to ${rupees(t.total - t.roundOff)}, but the bill's total is ${rupees(t.total)}. Check the quantities, prices and GST.`);
  if (t.total <= 0) throw new SupplierBillError("The bill's total must be more than zero.");

  const financialYear = billYear(input.billDate);
  const [same] = await tx
    .select({ number: supplierBill.number })
    .from(supplierBill)
    .where(
      and(
        eq(supplierBill.garageId, g),
        eq(supplierBill.supplierId, input.supplierId),
        eq(supplierBill.financialYear, financialYear),
        sql`lower(${supplierBill.supplierBillNo}) = lower(${supplierBillNo})`,
        ne(supplierBill.status, "void"),
        existing ? ne(supplierBill.id, existing.id) : undefined,
      ),
    )
    .limit(1);
  const duplicate = (as: string | null) => new SupplierBillError(`${sup.name}'s bill ${supplierBillNo} is already entered for ${financialYear}${as ? ` as ${as}` : ""}.`);
  if (same) throw duplicate(same.number);

  const values = {
    branchId: input.branchId,
    supplierId: input.supplierId,
    supplierBillNo,
    billDate: input.billDate,
    financialYear,
    dueDate,
    isInterState: input.interState,
    taxableAmount: t.taxableAmount,
    cgst: t.cgst,
    sgst: t.sgst,
    igst: t.igst,
    roundOff: t.roundOff,
    total: t.total,
    note: input.note?.trim() || null,
  };
  let id: string;
  try {
    if (existing) {
      id = existing.id;
      await tx.update(supplierBill).set({ ...values, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, g)));
      await tx.delete(supplierBillLine).where(and(eq(supplierBillLine.billId, id), eq(supplierBillLine.garageId, g)));
    } else {
      const [row] = await tx.insert(supplierBill).values({ garageId: g, ...values, createdBy: ctx.user.id }).returning({ id: supplierBill.id });
      id = row!.id;
    }
  } catch (err) {
    // Someone entered the same bill a moment ago.
    if (isDuplicate(err)) throw duplicate(null);
    throw err;
  }
  await tx.insert(supplierBillLine).values(
    lines.map((l, i) => ({
      garageId: g,
      billId: id,
      partId: l.partId,
      purchaseOrderLineId: l.purchaseOrderLineId ?? null,
      stockMovementId: l.stockMovementId ?? null,
      description: l.description,
      quantity: l.quantity,
      unitCost: l.unitCost,
      taxRate: l.taxRate,
      sortOrder: i,
    })),
  );
  await logActivity(tx, ctx, {
    action: existing ? "update" : "create",
    entityType: "supplier_bill",
    entityId: id,
    summary: `${existing ? "Changed" : "Entered"} ${sup.name}'s bill ${supplierBillNo} for ${rupees(t.total)}`,
    before: existing ? { total: existing.total, supplierBillNo: existing.supplierBillNo, dueDate: existing.dueDate } : undefined,
    after: { total: t.total, supplierBillNo, dueDate, lines: lines.length },
  });
  return { id, total: t.total };
}

/** Post a draft: it gets its number and is owed from now on. */
export async function postSupplierBill(tx: Tx, ctx: BillActor, id: string): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const b = await lockBill(tx, ctx, id);
  if (b.status !== "draft") throw new SupplierBillError(`${label(b)} is already ${b.status}.`);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "supplier_bill" });
  await tx.update(supplierBill).set({ status: "posted", number, postedBy: ctx.user.id, postedAt: sql`now()`, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, g)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "supplier_bill", entityId: id, summary: `Posted ${number}: supplier bill ${b.supplierBillNo} for ${rupees(b.total)}, due ${b.dueDate}`, before: { status: b.status }, after: { status: "posted" } });
  return { number };
}

/** Delete a draft that was never owed. */
export async function deleteDraftBill(tx: Tx, ctx: BillActor, id: string): Promise<{ supplierBillNo: string }> {
  const b = await lockBill(tx, ctx, id);
  if (b.status !== "draft") throw new SupplierBillError(`${label(b)} is ${b.status}. Only a draft can be deleted.`);
  await tx.delete(supplierBill).where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "delete", entityType: "supplier_bill", entityId: id, summary: `Deleted the draft of supplier bill ${b.supplierBillNo}`, before: { total: b.total, supplierBillNo: b.supplierBillNo } });
  return { supplierBillNo: b.supplierBillNo };
}

/** Void a posted bill. Money already paid must be dealt with first; return credits go back to their returns. */
export async function voidSupplierBill(tx: Tx, ctx: BillActor, id: string, reason: string): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const why = reason.trim();
  if (!why) throw new SupplierBillError("Give a reason for voiding the bill.");
  const b = await lockBill(tx, ctx, id);
  if (b.status !== "posted") throw new SupplierBillError(b.status === "draft" ? "This bill is a draft. Delete it instead." : `${label(b)} is already void.`);
  if (b.amountPaid > 0) throw new SupplierBillError(`${rupees(b.amountPaid)} is already paid on ${label(b)}. Cancel the payment first.`);
  await tx.delete(supplierCreditAllocation).where(and(eq(supplierCreditAllocation.billId, id), eq(supplierCreditAllocation.garageId, g)));
  await tx
    .update(supplierBill)
    .set({ status: "void", amountCredited: 0, voidedBy: ctx.user.id, voidedAt: sql`now()`, voidReason: why, updatedAt: sql`now()` })
    .where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, g)));
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "supplier_bill",
    entityId: id,
    summary: `Voided ${label(b)}: ${why}${b.amountCredited > 0 ? `; ${rupees(b.amountCredited)} of return credit is free again` : ""}`,
    before: { status: b.status, amountCredited: b.amountCredited },
    after: { status: "void", reason: why },
  });
  return { number: b.number! };
}

export type SupplierPaymentInput = {
  supplierId: string;
  /** Defaults to the first bill's branch. */
  branchId?: string | null;
  method: PaymentMethod;
  /** Paise. */
  amount: number;
  reference?: string | null;
  paidOn: string;
  note?: string | null;
  allocations: { billId: string; amount: number }[];
};

/** Pay one supplier for one or more of its bills. The amounts must add up; nothing is paid in advance. */
export async function recordSupplierPayment(tx: Tx, ctx: BillActor, input: SupplierPaymentInput): Promise<{ id: string; number: string }> {
  const g = ctx.garage.id;
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new SupplierBillError("Enter an amount more than zero.");
  if (!(input.method in PAYMENT_METHODS)) throw new SupplierBillError("Choose how you paid.");
  const reference = input.reference?.trim() || null;
  const referenceIssue = referenceError(input.method, reference);
  if (referenceIssue) throw new SupplierBillError(referenceIssue);
  if (input.paidOn > todayIST()) throw new SupplierBillError("The payment date can't be in the future.");
  if (input.allocations.length === 0) throw new SupplierBillError("Choose the bill this payment is for.");
  const by = new Map<string, number>();
  for (const a of input.allocations) {
    if (!Number.isInteger(a.amount) || a.amount <= 0) throw new SupplierBillError("Each bill's amount must be more than zero.");
    by.set(a.billId, (by.get(a.billId) ?? 0) + a.amount);
  }
  const allocated = [...by.values()].reduce((n, v) => n + v, 0);
  if (allocated !== input.amount) throw new SupplierBillError(`The amounts against bills (${rupees(allocated)}) must add up to ${rupees(input.amount)}.`);
  // An archived supplier can still be owed money.
  const [sup] = await tx.select({ name: supplier.name }).from(supplier).where(and(eq(supplier.id, input.supplierId), eq(supplier.garageId, g)));
  if (!sup) throw new SupplierBillError("This supplier no longer exists.");

  const bills = await lockPosted(tx, ctx, input.supplierId, [...by.keys()].sort());
  for (const b of bills) if (by.get(b.id)! > owedOn(b)) throw new SupplierBillError(owedOn(b) > 0 ? `Only ${rupees(owedOn(b))} is owed on ${label(b)}.` : `${label(b)} is already settled.`);
  const branchId = input.branchId ?? bills[0]!.branchId;
  const [at] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.id, branchId), eq(branch.garageId, g)));
  if (!at || !worksAt(ctx, at.id)) throw new SupplierBillError("Choose a branch you work at.");

  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "supplier_payment" });
  const [p] = await tx
    .insert(supplierPayment)
    .values({ garageId: g, branchId: at.id, supplierId: input.supplierId, number, method: input.method, amount: input.amount, reference, paidOn: input.paidOn, note: input.note?.trim() || null, createdBy: ctx.user.id })
    .returning({ id: supplierPayment.id });
  await tx.insert(supplierPaymentAllocation).values(bills.map((b) => ({ garageId: g, paymentId: p!.id, billId: b.id, amount: by.get(b.id)! })));
  for (const b of bills) await tx.update(supplierBill).set({ amountPaid: b.amountPaid + by.get(b.id)!, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, b.id), eq(supplierBill.garageId, g)));
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "supplier_payment",
    entityId: p!.id,
    summary: `Paid ${sup.name} ${rupees(input.amount)} by ${PAYMENT_METHODS[input.method]} (${number}) against ${bills.map((b) => b.number).join(", ")}`,
    after: { amount: input.amount, method: input.method, bills: bills.map((b) => ({ id: b.id, amount: by.get(b.id)! })) },
  });
  return { id: p!.id, number };
}

/** Undo a payment that didn't go through (a returned cheque, a mistake). Its bills are owed again. */
export async function cancelSupplierPayment(tx: Tx, ctx: BillActor, id: string, reason: string): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const why = reason.trim();
  if (!why) throw new SupplierBillError("Give a reason for cancelling the payment.");
  const [p] = await tx.select().from(supplierPayment).where(and(eq(supplierPayment.id, id), eq(supplierPayment.garageId, g))).for("update");
  if (!p) throw new SupplierBillError("This payment no longer exists.");
  if (p.cancelledAt) throw new SupplierBillError(`${p.number} is already cancelled.`);
  const allocations = await tx.select().from(supplierPaymentAllocation).where(and(eq(supplierPaymentAllocation.paymentId, id), eq(supplierPaymentAllocation.garageId, g)));
  const bills = await lockPosted(tx, ctx, p.supplierId, allocations.map((a) => a.billId).sort());
  for (const b of bills) {
    const back = allocations.find((a) => a.billId === b.id)!.amount;
    await tx.update(supplierBill).set({ amountPaid: b.amountPaid - back, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, b.id), eq(supplierBill.garageId, g)));
  }
  await tx.update(supplierPayment).set({ cancelledBy: ctx.user.id, cancelledAt: sql`now()`, cancelReason: why, updatedAt: sql`now()` }).where(and(eq(supplierPayment.id, id), eq(supplierPayment.garageId, g)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "supplier_payment", entityId: id, summary: `Cancelled ${p.number} of ${rupees(p.amount)}: ${why}. ${bills.map((b) => b.number).join(", ")} ${bills.length === 1 ? "is" : "are"} owed again`, after: { cancelled: true, reason: why } });
  return { number: p.number };
}

/** Locks a return and says how much of its credit is left. */
async function lockCredit(tx: Tx, ctx: BillActor, returnId: string) {
  const g = ctx.garage.id;
  const [r] = await tx.select().from(supplierReturn).where(and(eq(supplierReturn.id, returnId), eq(supplierReturn.garageId, g))).for("update");
  if (!r) throw new SupplierBillError("This return no longer exists.");
  if (r.cancelledAt) throw new SupplierBillError(`${r.number} was cancelled, so it has no credit.`);
  if (!worksAt(ctx, r.branchId)) throw new SupplierBillError("This return is from a branch you don't work at.");
  const [used] = await tx.select({ n: sql<string>`coalesce(sum(${supplierCreditAllocation.amount}), 0)` }).from(supplierCreditAllocation).where(and(eq(supplierCreditAllocation.returnId, returnId), eq(supplierCreditAllocation.garageId, g)));
  return { ret: r, left: r.total - Number(used!.n) };
}

/** Use what a supplier owes for returned goods against one of its bills. */
export async function applyReturnCredit(tx: Tx, ctx: BillActor, input: { returnId: string; billId: string; amount: number }): Promise<{ number: string }> {
  const g = ctx.garage.id;
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new SupplierBillError("Enter an amount more than zero.");
  const { ret, left } = await lockCredit(tx, ctx, input.returnId);
  if (input.amount > left) throw new SupplierBillError(left > 0 ? `${ret.number} has only ${rupees(left)} of credit left.` : `${ret.number} has no credit left.`);
  const [b] = await lockPosted(tx, ctx, ret.supplierId, [input.billId]);
  if (input.amount > owedOn(b!)) throw new SupplierBillError(owedOn(b!) > 0 ? `Only ${rupees(owedOn(b!))} is owed on ${label(b!)}.` : `${label(b!)} is already settled.`);
  await tx
    .insert(supplierCreditAllocation)
    .values({ garageId: g, returnId: ret.id, billId: b!.id, amount: input.amount, createdBy: ctx.user.id })
    .onConflictDoUpdate({ target: [supplierCreditAllocation.returnId, supplierCreditAllocation.billId], set: { amount: sql`${supplierCreditAllocation.amount} + ${input.amount}` } });
  await tx.update(supplierBill).set({ amountCredited: b!.amountCredited + input.amount, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, b!.id), eq(supplierBill.garageId, g)));
  await logActivity(tx, ctx, { action: "update", entityType: "supplier_bill", entityId: b!.id, summary: `Used ${rupees(input.amount)} of credit from ${ret.number} on ${label(b!)}`, before: { amountCredited: b!.amountCredited }, after: { amountCredited: b!.amountCredited + input.amount } });
  return { number: label(b!) };
}

/** Take a return's credit off a bill again. */
export async function removeReturnCredit(tx: Tx, ctx: BillActor, input: { returnId: string; billId: string }): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const { ret } = await lockCredit(tx, ctx, input.returnId);
  const [b] = await lockPosted(tx, ctx, ret.supplierId, [input.billId]);
  const [gone] = await tx
    .delete(supplierCreditAllocation)
    .where(and(eq(supplierCreditAllocation.returnId, ret.id), eq(supplierCreditAllocation.billId, b!.id), eq(supplierCreditAllocation.garageId, g)))
    .returning({ amount: supplierCreditAllocation.amount });
  if (!gone) throw new SupplierBillError(`${label(b!)} doesn't use credit from ${ret.number}.`);
  await tx.update(supplierBill).set({ amountCredited: b!.amountCredited - gone.amount, updatedAt: sql`now()` }).where(and(eq(supplierBill.id, b!.id), eq(supplierBill.garageId, g)));
  await logActivity(tx, ctx, { action: "update", entityType: "supplier_bill", entityId: b!.id, summary: `Took ${rupees(gone.amount)} of credit from ${ret.number} off ${label(b!)}`, before: { amountCredited: b!.amountCredited }, after: { amountCredited: b!.amountCredited - gone.amount } });
  return { number: label(b!) };
}
