import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { part, purchaseOrder, purchaseOrderLine, stockMovement, supplier, supplierBill, supplierCreditAllocation, supplierReturn, supplierReturnLine } from "@bms-carvolf/database/schema";
import { branchAllows } from "@bms-carvolf/authorization/access";
import type { DbOrTx, Tx } from "../../../server/db/types";
import type { GarageContext } from "../../../server/auth/session";
import { logActivity } from "../../../server/audit";
import { allocateNumber } from "../../../server/db/sequence";
import { adjustStock, isStockTracked, lockStocks, StockError } from "../../../server/inventory/stock";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { poTotals } from "../purchase-orders/schemas";
import { returnReasonLabel, type SupplierReturnValues } from "./schemas";

/*
 * Goods going back to a supplier. A return is recorded in one step, when the goods leave: stock goes
 * down, and the total at the price paid is what the supplier owes back. The order's received quantity
 * doesn't change. Nothing can go back twice: what is left is worked out under a lock on the order or
 * the Part In entry it came from.
 */

export type ReturnActor = Pick<GarageContext, "user" | "garage" | "staff" | "branches">;

export class SupplierReturnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupplierReturnError";
  }
}

type Source = "purchaseOrderLineId" | "stockMovementId";

/** Returned so far per order line or Part In entry, cancelled returns left out. In thousandths. */
export async function returnedSoFar(conn: DbOrTx, garageId: string, by: Source, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const col = supplierReturnLine[by];
  const rows = await conn
    .select({ id: col, quantity: sql<string>`sum(${supplierReturnLine.quantity})` })
    .from(supplierReturnLine)
    .innerJoin(supplierReturn, eq(supplierReturn.id, supplierReturnLine.returnId))
    .where(and(eq(supplierReturnLine.garageId, garageId), inArray(col, ids), isNull(supplierReturn.cancelledAt)))
    .groupBy(col);
  return new Map(rows.map((r) => [r.id!, toMilli(r.quantity)]));
}

type Received = { lineId: string; partId: string; name: string; received: string; unitCost: number | null; taxRate: number };

/** Locks what the goods came in on, and says who from, where to, and what arrived. */
async function lockSource(tx: Tx, garageId: string, source: SupplierReturnValues["source"]) {
  if (source.kind === "purchase_order") {
    const [po] = await tx
      .select({ id: purchaseOrder.id, number: purchaseOrder.number, branchId: purchaseOrder.branchId, supplierId: purchaseOrder.supplierId })
      .from(purchaseOrder)
      .where(and(eq(purchaseOrder.id, source.id), eq(purchaseOrder.garageId, garageId)))
      .for("update");
    if (!po) throw new SupplierReturnError("This purchase order no longer exists.");
    const lines: Received[] = await tx
      .select({ lineId: purchaseOrderLine.id, partId: part.id, name: part.name, received: purchaseOrderLine.quantityReceived, unitCost: purchaseOrderLine.unitCost, taxRate: purchaseOrderLine.taxRate })
      .from(purchaseOrderLine)
      .innerJoin(part, and(eq(part.id, purchaseOrderLine.partId), eq(part.garageId, garageId)))
      .where(eq(purchaseOrderLine.purchaseOrderId, po.id))
      .orderBy(asc(purchaseOrderLine.sortOrder));
    return { by: "purchaseOrderLineId" as Source, purchaseOrderId: po.id, label: po.number, branchId: po.branchId, supplierId: po.supplierId, lines };
  }
  const [m] = await tx
    .select({ lineId: stockMovement.id, partId: part.id, name: part.name, received: stockMovement.quantity, unitCost: stockMovement.unitCost, taxRate: part.taxRate, branchId: stockMovement.branchId, supplierId: stockMovement.refId })
    .from(stockMovement)
    .innerJoin(part, and(eq(part.id, stockMovement.partId), eq(part.garageId, garageId)))
    .where(and(eq(stockMovement.id, source.id), eq(stockMovement.garageId, garageId), eq(stockMovement.reason, "purchase_receipt"), eq(stockMovement.refType, "supplier")))
    .for("update", { of: stockMovement });
  if (!m?.supplierId) throw new SupplierReturnError("Only parts recorded with a supplier can be returned.");
  return { by: "stockMovementId" as Source, purchaseOrderId: null, label: "Part In", branchId: m.branchId, supplierId: m.supplierId, lines: [m] as Received[] };
}

const inPartOrder = <T extends { partId: string }>(xs: T[]) => [...xs].sort((a, b) => (a.partId < b.partId ? -1 : 1));

export async function createSupplierReturn(tx: Tx, ctx: ReturnActor, input: SupplierReturnValues): Promise<{ id: string; number: string; total: number }> {
  const g = ctx.garage.id;
  const src = await lockSource(tx, g, input.source);
  if (!ctx.branches.some((b) => b.id === src.branchId && branchAllows(b, "inventory"))) throw new SupplierReturnError("These parts were received at a branch you don't work at.");
  const [sup] = await tx.select({ name: supplier.name }).from(supplier).where(and(eq(supplier.id, src.supplierId), eq(supplier.garageId, g)));
  if (!sup) throw new SupplierReturnError("This supplier no longer exists.");

  const back = await returnedSoFar(tx, g, src.by, src.lines.map((l) => l.lineId));
  const byId = new Map(src.lines.map((l) => [l.lineId, l]));
  const seen = new Set<string>();
  const lines: (Received & { quantity: string })[] = [];
  for (const l of input.lines) {
    const from = byId.get(l.lineId);
    if (!from) throw new SupplierReturnError(`A part on this return isn't on ${src.label}.`);
    if (seen.has(l.lineId)) throw new SupplierReturnError(`${from.name} is on this return twice.`);
    seen.add(l.lineId);
    const q = toMilli(l.quantity);
    if (q <= 0) continue;
    const left = toMilli(from.received) - (back.get(l.lineId) ?? 0);
    if (q > left) throw new SupplierReturnError(left > 0 ? `Only ${fromMilli(left)} of ${from.name} can still be returned.` : `${from.name} has nothing left to return.`);
    lines.push({ ...from, quantity: fromMilli(q) });
  }
  if (lines.length === 0) throw new SupplierReturnError("Enter a quantity for at least one part.");

  await lockStocks(tx, { garageId: g, branchId: src.branchId }, lines.map((l) => l.partId));
  const totals = poTotals(lines.map((l) => ({ quantity: l.quantity, unitCost: l.unitCost, taxRate: l.taxRate })));
  const stockMoved = await isStockTracked(tx, g);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "supplier_return" });
  const [row] = await tx
    .insert(supplierReturn)
    .values({
      garageId: g,
      branchId: src.branchId,
      supplierId: src.supplierId,
      purchaseOrderId: src.purchaseOrderId,
      number,
      reason: input.reason,
      note: input.note ?? null,
      subtotal: totals.taxableAmount,
      taxTotal: totals.taxTotal,
      total: totals.total,
      stockMoved,
      createdBy: ctx.user.id,
    })
    .returning({ id: supplierReturn.id });
  await tx.insert(supplierReturnLine).values(
    lines.map((l, i) => ({ garageId: g, returnId: row!.id, partId: l.partId, [src.by]: l.lineId, quantity: l.quantity, unitCost: l.unitCost, taxRate: l.taxRate, sortOrder: i })),
  );
  if (stockMoved) {
    for (const l of inPartOrder(lines)) {
      try {
        await adjustStock(tx, { garageId: g, branchId: src.branchId, partId: l.partId, userId: ctx.user.id }, { quantity: `-${l.quantity}`, reason: "supplier_return", unitCost: l.unitCost, refType: "supplier_return", refId: row!.id, note: number, arrivedOn: src.by === "stockMovementId" ? { movementId: l.lineId } : { refType: "purchase_order_line", refId: l.lineId } });
      } catch (err) {
        if (err instanceof StockError) throw new SupplierReturnError(`${l.name}: ${err.message}`);
        throw err;
      }
    }
  }
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "supplier_return",
    entityId: row!.id,
    summary: `Returned ${lines.length} ${lines.length === 1 ? "part" : "parts"} to ${sup.name} on ${number} (${src.label}, ${returnReasonLabel(input.reason)})`,
    after: { total: totals.total, lines: lines.map((l) => ({ partId: l.partId, quantity: l.quantity })) },
  });
  return { id: row!.id, number, total: totals.total };
}

/**
 * Undo a return that didn't happen. The goods go back into stock if the return took them out, and
 * job cards waiting for them get them, as with any receipt.
 */
export async function cancelSupplierReturn(tx: Tx, ctx: ReturnActor, id: string): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const [r] = await tx
    .select()
    .from(supplierReturn)
    .where(and(eq(supplierReturn.id, id), eq(supplierReturn.garageId, g)))
    .for("update");
  if (!r) throw new SupplierReturnError("This return no longer exists.");
  if (r.cancelledAt) throw new SupplierReturnError(`${r.number} is already cancelled.`);
  if (!ctx.branches.some((b) => b.id === r.branchId && branchAllows(b, "inventory"))) throw new SupplierReturnError("This return is from a branch you don't work at.");
  // Its credit may already have settled a bill. Using credit locks the return too, so none can slip in now.
  const [used] = await tx
    .select({ number: supplierBill.number })
    .from(supplierCreditAllocation)
    .innerJoin(supplierBill, eq(supplierBill.id, supplierCreditAllocation.billId))
    .where(and(eq(supplierCreditAllocation.returnId, r.id), eq(supplierCreditAllocation.garageId, g)))
    .limit(1);
  if (used) throw new SupplierReturnError(`${r.number}'s credit is used on ${used.number}. Take it off that bill first.`);
  if (r.stockMoved && (await isStockTracked(tx, g))) {
    const lines = await tx.select({ partId: supplierReturnLine.partId, quantity: supplierReturnLine.quantity }).from(supplierReturnLine).where(and(eq(supplierReturnLine.returnId, r.id), eq(supplierReturnLine.garageId, g)));
    // Job cards are locked before stock rows, and stock rows in part order.
    const waiting = await lockSheetsWaitingFor(tx, g, r.branchId, [...new Set(lines.map((l) => l.partId))]);
    for (const l of inPartOrder(lines)) {
      await adjustStock(tx, { garageId: g, branchId: r.branchId, partId: l.partId, userId: ctx.user.id }, { quantity: l.quantity, reason: "correction", refType: "supplier_return", refId: r.id, note: `${r.number} cancelled` });
    }
    await fillWaitingSheets(tx, ctx, waiting, `${r.number} was cancelled`);
  }
  await tx.update(supplierReturn).set({ cancelledBy: ctx.user.id, cancelledAt: sql`now()` }).where(and(eq(supplierReturn.id, r.id), eq(supplierReturn.garageId, g)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "supplier_return", entityId: r.id, summary: `Cancelled return ${r.number}`, after: { cancelled: true } });
  return { number: r.number };
}
