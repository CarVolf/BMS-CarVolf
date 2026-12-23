import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { branch, part, purchaseOrder, purchaseOrderLine, supplier } from "@bms-carvolf/database/schema";
import { allocateNumber } from "../../../server/db/sequence";
import type { Tx } from "../../../server/db/types";
import { logActivity } from "../../../server/audit";
import { notify } from "../../notifications/notify";
import type { GarageContext } from "../../../server/auth/session";
import { receiveStock } from "../../../server/inventory/stock";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { poTotals, statusAfterReceipt, type PoStatus } from "./schemas";
import { purchaseOrderStatus } from "../../../config/status";

/*
 * Purchase order business rules. Every function runs inside the caller's transaction, locks
 * the purchase_order row it changes, and writes the activity log in the same transaction.
 * Stock only moves through src/server/inventory/stock.ts (receiveStock).
 */

export type PoActor = Pick<GarageContext, "user" | "garage" | "staff">;

export class PurchaseOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PurchaseOrderError";
  }
}

export type PoLineDraft = {
  partId: string;
  /** Decimal string, e.g. "2" or "3.5". */
  quantity: string;
  /** Paise. undefined → the part's purchase price; null → blank for the supplier to fill. */
  unitCost?: number | null;
  /** Basis points. Defaults to the part's tax rate. */
  taxRate?: number | null;
};

export type PurchaseOrderDraftInput = {
  /**
   * undefined → the garage's default supplier, or none when there is no active default.
   * null → no supplier. A supplier is never required: it can be chosen later on the draft.
   */
  supplierId?: string | null;
  branchId: string;
  /** Set when raised from a job card's shortages; such POs are never deleted. */
  workOrderId?: string | null;
  expectedDate?: string | null;
  paymentTermsDays?: number | null;
  notes?: string | null;
  lines: PoLineDraft[];
};

async function lockPo(tx: Tx, garageId: string, id: string) {
  const [po] = await tx
    .select()
    .from(purchaseOrder)
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, garageId)))
    .for("update");
  if (!po) throw new PurchaseOrderError("This purchase order no longer exists.");
  return po;
}

type ResolvedSupplier = { id: string; name: string; paymentTermsDays: number | null } | null;

/**
 * A given supplier must exist and be active. Without one (undefined) the garage's active default
 * is used when there is one; otherwise, and for null, the PO has no supplier.
 */
async function resolveSupplier(tx: Tx, garageId: string, supplierId?: string | null): Promise<ResolvedSupplier> {
  if (supplierId === null) return null;
  const [row] = await tx
    .select({ id: supplier.id, name: supplier.name, paymentTermsDays: supplier.paymentTermsDays, isActive: supplier.isActive })
    .from(supplier)
    .where(
      and(
        eq(supplier.garageId, garageId),
        isNull(supplier.deletedAt),
        supplierId ? eq(supplier.id, supplierId) : and(eq(supplier.isDefault, true), eq(supplier.isActive, true)),
      ),
    )
    .limit(1);
  if (!row) {
    if (supplierId) throw new PurchaseOrderError("Supplier not found.");
    return null;
  }
  if (!row.isActive) throw new PurchaseOrderError(`${row.name} is inactive. Choose another supplier.`);
  return { id: row.id, name: row.name, paymentTermsDays: row.paymentTermsDays };
}

const withSupplier = (sup: ResolvedSupplier) => (sup ? ` with ${sup.name}` : "");

async function assertBranch(tx: Tx, garageId: string, branchId: string) {
  const [row] = await tx
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.id, branchId), eq(branch.garageId, garageId), isNull(branch.deletedAt), eq(branch.status, "active")));
  if (!row) throw new PurchaseOrderError("Branch not found.");
}

/** Validate parts belong to the garage, fill defaults, merge repeated parts. */
async function prepareLines(tx: Tx, garageId: string, lines: PoLineDraft[]) {
  if (lines.length === 0) throw new PurchaseOrderError("Add at least one part.");
  const ids = [...new Set(lines.map((l) => l.partId))];
  const parts = await tx
    .select({ id: part.id, name: part.name, taxRate: part.taxRate, purchasePrice: part.purchasePrice })
    .from(part)
    .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), inArray(part.id, ids)));
  const byId = new Map(parts.map((p) => [p.id, p]));
  const merged = new Map<string, { partId: string; quantityMilli: number; unitCost: number | null; taxRate: number }>();
  for (const l of lines) {
    const p = byId.get(l.partId);
    if (!p) throw new PurchaseOrderError("A part on this order isn't in the catalogue.");
    let q: number;
    try {
      q = toMilli(l.quantity);
    } catch {
      throw new PurchaseOrderError(`Quantity for ${p.name} isn't a number.`);
    }
    if (q <= 0) throw new PurchaseOrderError(`Quantity for ${p.name} must be more than zero.`);
    if (l.unitCost != null && (!Number.isInteger(l.unitCost) || l.unitCost < 0)) throw new PurchaseOrderError(`Unit cost for ${p.name} isn't valid.`);
    const existing = merged.get(l.partId);
    if (existing) {
      existing.quantityMilli += q;
      continue;
    }
    merged.set(l.partId, {
      partId: l.partId,
      quantityMilli: q,
      unitCost: l.unitCost === undefined ? (p.purchasePrice ?? null) : l.unitCost,
      taxRate: l.taxRate ?? p.taxRate,
    });
  }
  return [...merged.values()].map((l, i) => ({
    partId: l.partId,
    quantityOrdered: fromMilli(l.quantityMilli),
    unitCost: l.unitCost,
    taxRate: l.taxRate,
    sortOrder: i,
  }));
}

function totalsOf(lines: { quantityOrdered: string; unitCost: number | null; taxRate: number }[]) {
  const t = poTotals(lines.map((l) => ({ quantity: l.quantityOrdered, unitCost: l.unitCost, taxRate: l.taxRate })));
  return { subtotal: t.taxableAmount, taxTotal: t.taxTotal, total: t.total };
}

/** Create a purchase order (draft or placed). The PO number is allocated here, on first save. */
export async function createPurchaseOrder(
  tx: Tx,
  ctx: PoActor,
  input: PurchaseOrderDraftInput,
  status: "draft" | "pending" = "draft",
): Promise<{ id: string; number: string }> {
  const g = ctx.garage.id;
  const sup = await resolveSupplier(tx, g, input.supplierId);
  await assertBranch(tx, g, input.branchId);
  const lines = await prepareLines(tx, g, input.lines);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "purchase_order" });
  const placed = status === "pending";
  const [po] = await tx
    .insert(purchaseOrder)
    .values({
      garageId: g,
      branchId: input.branchId,
      supplierId: sup?.id ?? null,
      number,
      status,
      workOrderId: input.workOrderId ?? null,
      expectedDate: input.expectedDate ?? null,
      paymentTermsDays: input.paymentTermsDays ?? sup?.paymentTermsDays ?? null,
      notes: input.notes ?? null,
      createdBy: ctx.user.id,
      approvedBy: placed ? ctx.user.id : null,
      approvedAt: placed ? sql`now()` : null,
      ...totalsOf(lines),
    })
    .returning({ id: purchaseOrder.id });
  await tx.insert(purchaseOrderLine).values(lines.map((l) => ({ ...l, purchaseOrderId: po!.id })));
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "purchase_order",
    entityId: po!.id,
    summary: placed
      ? `Placed ${number}${withSupplier(sup)} (${lines.length} ${lines.length === 1 ? "item" : "items"})`
      : `Saved ${number}${sup ? ` for ${sup.name}` : ""} as a draft (${lines.length} ${lines.length === 1 ? "item" : "items"})`,
  });
  return { id: po!.id, number };
}

/**
 * Raise a draft PO (e.g. from a job card's parts). Without a supplier it goes to the garage's
 * default supplier, or to no supplier when none is set; blank unit costs fall back to the part's
 * purchase price.
 */
export function createPurchaseOrderDraft(tx: Tx, ctx: PoActor, input: PurchaseOrderDraftInput) {
  return createPurchaseOrder(tx, ctx, input, "draft");
}

/** Replace a draft's header and lines; optionally place it in the same step. */
export async function updateDraftPurchaseOrder(
  tx: Tx,
  ctx: PoActor,
  id: string,
  input: PurchaseOrderDraftInput,
  place = false,
): Promise<{ id: string; number: string }> {
  const g = ctx.garage.id;
  const po = await lockPo(tx, g, id);
  if (po.status !== "draft") throw new PurchaseOrderError(`${po.number} has been placed and can't be edited.`);
  // undefined keeps the draft's supplier; null clears it.
  const sup = await resolveSupplier(tx, g, input.supplierId === undefined ? po.supplierId : input.supplierId);
  await assertBranch(tx, g, input.branchId);
  const lines = await prepareLines(tx, g, input.lines);
  await tx.delete(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, id));
  await tx.insert(purchaseOrderLine).values(lines.map((l) => ({ ...l, purchaseOrderId: id })));
  await tx
    .update(purchaseOrder)
    .set({
      supplierId: sup?.id ?? null,
      branchId: input.branchId,
      expectedDate: input.expectedDate ?? null,
      paymentTermsDays: input.paymentTermsDays ?? null,
      notes: input.notes ?? null,
      ...totalsOf(lines),
      ...(place ? { status: "pending" as const, approvedBy: ctx.user.id, approvedAt: sql`now()` } : {}),
    })
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, g)));
  await logActivity(tx, ctx, {
    action: place ? "status_change" : "update",
    entityType: "purchase_order",
    entityId: id,
    summary: place ? `Placed ${po.number}${withSupplier(sup)} (${lines.length} ${lines.length === 1 ? "item" : "items"})` : `Updated draft ${po.number}`,
  });
  return { id, number: po.number };
}

/** Draft → Pending (sent to the supplier). */
export async function placePurchaseOrder(tx: Tx, ctx: PoActor, id: string) {
  const g = ctx.garage.id;
  const po = await lockPo(tx, g, id);
  if (po.status !== "draft") throw new PurchaseOrderError(`${po.number} has already been placed.`);
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, id));
  if (!n) throw new PurchaseOrderError("Add at least one part before placing the order.");
  // A supplier isn't required to place an order; one that is set must still be active.
  await resolveSupplier(tx, g, po.supplierId);
  await tx
    .update(purchaseOrder)
    .set({ status: "pending", approvedBy: ctx.user.id, approvedAt: sql`now()` })
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, g)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "purchase_order", entityId: id, summary: `Placed ${po.number}`, before: { status: "draft" }, after: { status: "pending" } });
  return { number: po.number };
}

export type ReceiptLine = {
  lineId: string;
  /** Decimal string; "0" skips the line. */
  quantity: string;
  /** Paise. Updates the line's unit cost when set; null/undefined keeps it. */
  unitCost?: number | null;
};

/**
 * Receive goods. Each line with a quantity goes into stock at the PO's branch through
 * receiveStock, quantity_received moves up, and the status becomes partially received or
 * received. Receiving more than what's outstanding is rejected (and the DB check backs it up).
 * Open job cards at that branch waiting on the received parts then get their pending lines
 * reserved, oldest sheet first, in the same transaction.
 */
export async function receivePurchaseOrder(
  tx: Tx,
  ctx: PoActor,
  id: string,
  receipt: ReceiptLine[],
): Promise<{ number: string; status: PoStatus; reservedForJobs: number }> {
  const g = ctx.garage.id;
  const po = await lockPo(tx, g, id);
  if (po.status !== "pending" && po.status !== "partially_received") {
    throw new PurchaseOrderError(`${po.number} is ${purchaseOrderStatus[po.status].label.toLowerCase()}; only placed orders can be received.`);
  }
  const lines = await tx
    .select({
      id: purchaseOrderLine.id,
      partId: purchaseOrderLine.partId,
      partName: part.name,
      quantityOrdered: purchaseOrderLine.quantityOrdered,
      quantityReceived: purchaseOrderLine.quantityReceived,
      unitCost: purchaseOrderLine.unitCost,
      taxRate: purchaseOrderLine.taxRate,
    })
    .from(purchaseOrderLine)
    .innerJoin(part, eq(purchaseOrderLine.partId, part.id))
    .where(eq(purchaseOrderLine.purchaseOrderId, id))
    .orderBy(asc(purchaseOrderLine.sortOrder));
  const byId = new Map(lines.map((l) => [l.id, l]));

  // Lock the job cards waiting on these parts before stock moves (sheet → stock lock order).
  const incoming = receipt.flatMap((r) => {
    const line = byId.get(r.lineId);
    try {
      return line && toMilli(r.quantity) > 0 ? [line.partId] : [];
    } catch {
      return [];
    }
  });
  const waiting = await lockSheetsWaitingFor(tx, g, po.branchId, [...new Set(incoming)]);

  const seen = new Set<string>();
  const received: { part: string; quantity: string }[] = [];
  for (const r of receipt) {
    const line = byId.get(r.lineId);
    if (!line) throw new PurchaseOrderError("A line on this receipt isn't on the purchase order.");
    if (seen.has(r.lineId)) throw new PurchaseOrderError(`${line.partName} appears twice on the receipt.`);
    seen.add(r.lineId);
    let q: number;
    try {
      q = toMilli(r.quantity);
    } catch {
      throw new PurchaseOrderError(`Quantity for ${line.partName} isn't a number.`);
    }
    if (q < 0) throw new PurchaseOrderError(`Quantity for ${line.partName} can't be negative.`);
    if (r.unitCost != null && (!Number.isInteger(r.unitCost) || r.unitCost < 0)) throw new PurchaseOrderError(`Unit cost for ${line.partName} isn't valid.`);
    if (q === 0) {
      if (r.unitCost != null && r.unitCost !== line.unitCost) {
        await tx.update(purchaseOrderLine).set({ unitCost: r.unitCost }).where(eq(purchaseOrderLine.id, line.id));
        line.unitCost = r.unitCost;
      }
      continue;
    }
    const remaining = toMilli(line.quantityOrdered) - toMilli(line.quantityReceived);
    if (q > remaining) throw new PurchaseOrderError(`Only ${fromMilli(remaining)} of ${line.partName} is still to be received.`);
    const unitCost = r.unitCost ?? line.unitCost;
    const newReceived = fromMilli(toMilli(line.quantityReceived) + q);
    await tx.update(purchaseOrderLine).set({ quantityReceived: newReceived, unitCost }).where(eq(purchaseOrderLine.id, line.id));
    line.quantityReceived = newReceived;
    line.unitCost = unitCost;
    await receiveStock(
      tx,
      { garageId: g, branchId: po.branchId, partId: line.partId, userId: ctx.user.id },
      { quantity: fromMilli(q), unitCost, purchaseOrderLineId: line.id, note: po.number },
    );
    received.push({ part: line.partName, quantity: fromMilli(q) });
  }
  if (received.length === 0) throw new PurchaseOrderError("Enter a quantity received for at least one part.");

  const reservedForJobs = await fillWaitingSheets(tx, ctx, waiting, `${po.number} arrived`);

  const status = statusAfterReceipt(lines);
  await tx
    .update(purchaseOrder)
    .set({ status, ...totalsOf(lines) })
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, g)));
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "purchase_order",
    entityId: id,
    summary: `Received ${received.length} item${received.length === 1 ? "" : "s"} on ${po.number} (${purchaseOrderStatus[status].label})`,
    before: { status: po.status },
    after: { status, received, reservedForJobs },
  });
  await notify(tx, ctx, {
    event: "stock_updated",
    module: "inventory",
    branchId: po.branchId,
    title: `Stock received on ${po.number}`,
    body: `${received.length === 1 ? `${received[0]!.quantity} × ${received[0]!.part}` : `${received.length} parts`} · ${purchaseOrderStatus[status].label}`,
    entityType: "purchase_order",
    entityId: id,
  });
  return { number: po.number, status, reservedForJobs };
}

/** Cancel a draft, or a placed order nothing has been received against. No stock effect. */
export async function cancelPurchaseOrder(tx: Tx, ctx: PoActor, id: string, reason?: string | null) {
  const g = ctx.garage.id;
  const po = await lockPo(tx, g, id);
  if (po.status !== "draft" && po.status !== "pending") {
    throw new PurchaseOrderError(
      po.status === "cancelled" ? `${po.number} is already cancelled.` : `Goods have been received against ${po.number}, so it can't be cancelled.`,
    );
  }
  const [{ any }] = await tx
    .select({ any: sql<boolean>`coalesce(bool_or(${purchaseOrderLine.quantityReceived} > 0), false)` })
    .from(purchaseOrderLine)
    .where(eq(purchaseOrderLine.purchaseOrderId, id));
  if (any) throw new PurchaseOrderError(`Goods have been received against ${po.number}, so it can't be cancelled.`);
  await tx.update(purchaseOrder).set({ status: "cancelled" }).where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, g)));
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "purchase_order",
    entityId: id,
    summary: `Cancelled ${po.number}${reason ? `: ${reason}` : ""}`,
    before: { status: po.status },
    after: { status: "cancelled" },
  });
  return { number: po.number };
}
