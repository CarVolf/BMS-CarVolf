import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { part, purchaseOrder, purchaseOrderLine, stockMovement, supplier, supplierBill, supplierBillLine, supplierCreditAllocation, supplierReturn } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../../server/db/types";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { AGE_BUCKETS, ageBucket, owedOn, type AgeBucket } from "./money";

/*
 * What is owed to suppliers, and how bills compare with what came in. Plain reads: the caller passes the
 * garage and the branches the person may see, after checking their rights.
 */

export type SupplierBalance = {
  supplierId: string;
  name: string;
  billed: number;
  paid: number;
  credited: number;
  /** billed − paid − credited. */
  owed: number;
  /** What is owed, by how overdue it is. Adds up to `owed`. */
  ages: Record<AgeBucket, number>;
  /** Credit from returns not used on a bill yet. Not taken off `owed`. */
  creditLeft: number;
};

/** Every supplier with posted bills or unused credit at these branches, most owed first. */
export async function supplierBalances(conn: DbOrTx, garageId: string, branchIds: string[], today: string): Promise<SupplierBalance[]> {
  if (branchIds.length === 0) return [];
  const [bills, credits] = await Promise.all([
    conn
      .select({ supplierId: supplierBill.supplierId, name: supplier.name, dueDate: supplierBill.dueDate, total: supplierBill.total, amountPaid: supplierBill.amountPaid, amountCredited: supplierBill.amountCredited })
      .from(supplierBill)
      .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
      .where(and(eq(supplierBill.garageId, garageId), eq(supplierBill.status, "posted"), inArray(supplierBill.branchId, branchIds))),
    creditsLeft(conn, garageId, branchIds),
  ]);
  const by = new Map<string, SupplierBalance>();
  const at = (supplierId: string, name: string) => {
    const found = by.get(supplierId) ?? { supplierId, name, billed: 0, paid: 0, credited: 0, owed: 0, ages: Object.fromEntries(AGE_BUCKETS.map((b) => [b, 0])) as Record<AgeBucket, number>, creditLeft: 0 };
    by.set(supplierId, found);
    return found;
  };
  for (const b of bills) {
    const s = at(b.supplierId, b.name);
    const owed = owedOn(b);
    s.billed += b.total;
    s.paid += b.amountPaid;
    s.credited += b.amountCredited;
    s.owed += owed;
    s.ages[ageBucket(b.dueDate, today)] += owed;
  }
  for (const c of credits) at(c.supplierId, c.supplierName).creditLeft += c.left;
  return [...by.values()].sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
}

export type ReturnCredit = { returnId: string; number: string; supplierId: string; supplierName: string; total: number; left: number };

/** Returns whose credit isn't used up, oldest first. */
export async function creditsLeft(conn: DbOrTx, garageId: string, branchIds: string[], supplierId?: string): Promise<ReturnCredit[]> {
  if (branchIds.length === 0) return [];
  const used = conn
    .select({ returnId: supplierCreditAllocation.returnId, n: sql<string>`sum(${supplierCreditAllocation.amount})`.as("used") })
    .from(supplierCreditAllocation)
    .where(eq(supplierCreditAllocation.garageId, garageId))
    .groupBy(supplierCreditAllocation.returnId)
    .as("u");
  const rows = await conn
    .select({ returnId: supplierReturn.id, number: supplierReturn.number, supplierId: supplierReturn.supplierId, supplierName: supplier.name, total: supplierReturn.total, used: used.n })
    .from(supplierReturn)
    .innerJoin(supplier, eq(supplier.id, supplierReturn.supplierId))
    .leftJoin(used, eq(used.returnId, supplierReturn.id))
    .where(and(eq(supplierReturn.garageId, garageId), isNull(supplierReturn.cancelledAt), inArray(supplierReturn.branchId, branchIds), supplierId ? eq(supplierReturn.supplierId, supplierId) : undefined, sql`${supplierReturn.total} > coalesce(${used.n}, 0)`))
    .orderBy(asc(supplierReturn.createdAt), asc(supplierReturn.id));
  return rows.map(({ used: u, ...r }) => ({ ...r, left: r.total - Number(u ?? 0) }));
}

type Source = "purchaseOrderLineId" | "stockMovementId";

/** Billed so far per order line or Part In entry, void bills left out and one bill skipped if asked. In thousandths. */
async function billedSoFar(conn: DbOrTx, garageId: string, by: Source, ids: string[], except?: string): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const col = supplierBillLine[by];
  const rows = await conn
    .select({ id: col, quantity: sql<string>`sum(${supplierBillLine.quantity})` })
    .from(supplierBillLine)
    .innerJoin(supplierBill, eq(supplierBill.id, supplierBillLine.billId))
    .where(and(eq(supplierBillLine.garageId, garageId), inArray(col, ids), ne(supplierBill.status, "void"), except ? ne(supplierBill.id, except) : undefined))
    .groupBy(col);
  return new Map(rows.map((r) => [r.id!, toMilli(r.quantity)]));
}

export type Unbilled = { source: Source; id: string; from: string; partId: string; name: string; partNumber: string; unit: string; quantity: string; unitCost: number | null; taxRate: number };
const UNBILLED_LIMIT = 200;

/** What came in from a supplier at a branch and isn't on a bill yet, newest first: what a new bill starts from. */
export async function unbilledReceipts(conn: DbOrTx, garageId: string, supplierId: string, branchId: string, exceptBillId?: string): Promise<Unbilled[]> {
  const [orders, partIns] = await Promise.all([
    conn
      .select({ id: purchaseOrderLine.id, from: purchaseOrder.number, partId: part.id, name: part.name, partNumber: part.partNumber, unit: part.unit, quantity: purchaseOrderLine.quantityReceived, unitCost: purchaseOrderLine.unitCost, taxRate: purchaseOrderLine.taxRate })
      .from(purchaseOrderLine)
      .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
      .innerJoin(part, eq(part.id, purchaseOrderLine.partId))
      .where(and(eq(purchaseOrder.garageId, garageId), eq(purchaseOrder.supplierId, supplierId), eq(purchaseOrder.branchId, branchId), sql`${purchaseOrderLine.quantityReceived} > 0`))
      .orderBy(desc(purchaseOrder.createdAt), asc(purchaseOrderLine.sortOrder))
      .limit(UNBILLED_LIMIT),
    conn
      .select({ id: stockMovement.id, partId: part.id, name: part.name, partNumber: part.partNumber, unit: part.unit, quantity: stockMovement.quantity, unitCost: stockMovement.unitCost, taxRate: part.taxRate })
      .from(stockMovement)
      .innerJoin(part, eq(part.id, stockMovement.partId))
      .where(and(eq(stockMovement.garageId, garageId), eq(stockMovement.branchId, branchId), eq(stockMovement.reason, "purchase_receipt"), eq(stockMovement.refType, "supplier"), eq(stockMovement.refId, supplierId)))
      .orderBy(desc(stockMovement.createdAt), asc(stockMovement.id))
      .limit(UNBILLED_LIMIT),
  ]);
  const [onOrders, onPartIns] = await Promise.all([
    billedSoFar(conn, garageId, "purchaseOrderLineId", orders.map((l) => l.id), exceptBillId),
    billedSoFar(conn, garageId, "stockMovementId", partIns.map((l) => l.id), exceptBillId),
  ]);
  return [
    ...orders.map((l) => ({ ...l, source: "purchaseOrderLineId" as const, left: toMilli(l.quantity) - (onOrders.get(l.id) ?? 0) })),
    ...partIns.map((l) => ({ ...l, from: "Part In", source: "stockMovementId" as const, left: toMilli(l.quantity) - (onPartIns.get(l.id) ?? 0) })),
  ].flatMap(({ left, ...l }) => (left > 0 ? [{ ...l, quantity: fromMilli(left) }] : []));
}

export type BillDifference = {
  lineId: string;
  /** Received less what other bills already charge for: what this bill should be for. */
  expected: string;
  /** This bill's quantity over (+) or under (−) that. "0" when they agree. */
  quantity: string;
  /** This bill's price less the price on the order or Part In, in paise. Null when that price isn't known. */
  price: number | null;
};

/** How a bill's lines differ from what was received. Lines that match nothing received aren't here. */
export async function billDifferences(conn: DbOrTx, garageId: string, billId: string): Promise<BillDifference[]> {
  const lines = await conn
    .select({ id: supplierBillLine.id, quantity: supplierBillLine.quantity, unitCost: supplierBillLine.unitCost, poLineId: supplierBillLine.purchaseOrderLineId, moveId: supplierBillLine.stockMovementId, poReceived: purchaseOrderLine.quantityReceived, poCost: purchaseOrderLine.unitCost, moveQuantity: stockMovement.quantity, moveCost: stockMovement.unitCost })
    .from(supplierBillLine)
    .leftJoin(purchaseOrderLine, eq(purchaseOrderLine.id, supplierBillLine.purchaseOrderLineId))
    .leftJoin(stockMovement, eq(stockMovement.id, supplierBillLine.stockMovementId))
    .where(and(eq(supplierBillLine.billId, billId), eq(supplierBillLine.garageId, garageId)))
    .orderBy(asc(supplierBillLine.sortOrder));
  const [onOrders, onPartIns] = await Promise.all([
    billedSoFar(conn, garageId, "purchaseOrderLineId", lines.flatMap((l) => l.poLineId ?? []), billId),
    billedSoFar(conn, garageId, "stockMovementId", lines.flatMap((l) => l.moveId ?? []), billId),
  ]);
  return lines.flatMap((l) => {
    const received = l.poReceived ?? l.moveQuantity;
    if (received == null) return [];
    const expected = Math.max(toMilli(received) - ((l.poLineId ? onOrders.get(l.poLineId) : onPartIns.get(l.moveId!)) ?? 0), 0);
    const cost = l.poLineId ? l.poCost : l.moveCost;
    return [{ lineId: l.id, expected: fromMilli(expected), quantity: fromMilli(toMilli(l.quantity) - expected), price: cost == null ? null : l.unitCost - cost }];
  });
}
