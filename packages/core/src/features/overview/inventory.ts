import "server-only";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { part, purchaseOrder, purchaseOrderLine, stockLevel, supplier } from "@bms-carvolf/database/schema";
import { inGarage, liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../server/db";
import type { DbOrTx } from "../../server/db/types";
import { OPEN_STATUSES, RECEIVABLE_STATUSES, type PoStatus } from "../inventory/purchase-orders/schemas";
import { getInventorySettings } from "../settings/settings-store";

/*
 * Overview → Inventory reads, for one branch: stock is kept per branch, and access to Inventory is
 * decided for the active one. Callers have passed requireModule("dashboard") and can(inventory, view).
 * In, low and out of stock mean what they do in the Parts Catalogue (parts/queries.ts partWhere).
 */

export type StockScope = { garageId: string; branchId: string };

export const OVERVIEW_LIST_LIMIT = 8;

const available = sql`coalesce(${stockLevel.onHand} - ${stockLevel.reserved}, 0)`;
const reorder = sql`coalesce(${part.reorderLevel}, 0)`;
const levelHere = (s: StockScope) => and(eq(stockLevel.partId, part.id), eq(stockLevel.branchId, s.branchId), eq(stockLevel.garageId, s.garageId));

export type InventoryHeadline = {
  /** Off: the garage marks parts In or Out of Stock by hand, so there is no low count or value. */
  trackQuantity: boolean;
  parts: number;
  low: number;
  out: number;
  /** Paise: quantity on hand × purchase price, as Reports → Stock Valuation. Parts without a price add nothing. */
  stockValue: number;
  openOrders: number;
  /** Paise: quantity still to come × ordered cost, with GST. */
  awaitingValue: number;
};

export async function inventoryHeadline(s: StockScope, q: DbOrTx = db): Promise<InventoryHeadline> {
  const { trackQuantity } = await getInventorySettings(s.garageId, q);
  const [[stock], [orders], [awaiting]] = await Promise.all([
    q
      .select({
        parts: count(),
        low: sql<number>`count(*) filter (where ${available} > 0 and ${available} <= ${reorder})::int`,
        out: sql<number>`count(*) filter (where ${available} <= 0)::int`,
        marked: sql<number>`count(*) filter (where not ${part.isAvailable})::int`,
        value: sql<string>`coalesce(sum(round(${stockLevel.onHand} * ${part.purchasePrice})) filter (where ${stockLevel.onHand} > 0), 0)::bigint`,
      })
      .from(part)
      .leftJoin(stockLevel, levelHere(s))
      .where(liveInGarage(part, s.garageId)),
    q
      .select({ n: count() })
      .from(purchaseOrder)
      .where(inGarage(purchaseOrder, s.garageId, eq(purchaseOrder.branchId, s.branchId), inArray(purchaseOrder.status, [...OPEN_STATUSES]))),
    q
      .select({
        value: sql<string>`coalesce(sum(round((${purchaseOrderLine.quantityOrdered} - ${purchaseOrderLine.quantityReceived}) * coalesce(${purchaseOrderLine.unitCost}, 0) * (10000 + ${purchaseOrderLine.taxRate}) / 10000)), 0)::bigint`,
      })
      .from(purchaseOrderLine)
      .innerJoin(purchaseOrder, eq(purchaseOrderLine.purchaseOrderId, purchaseOrder.id))
      .where(inGarage(purchaseOrder, s.garageId, eq(purchaseOrder.branchId, s.branchId), inArray(purchaseOrder.status, [...RECEIVABLE_STATUSES]))),
  ]);
  return {
    trackQuantity,
    parts: stock?.parts ?? 0,
    low: trackQuantity ? (stock?.low ?? 0) : 0,
    out: (trackQuantity ? stock?.out : stock?.marked) ?? 0,
    stockValue: trackQuantity ? Number(stock?.value ?? 0) : 0,
    openOrders: orders?.n ?? 0,
    awaitingValue: Number(awaiting?.value ?? 0),
  };
}

export type ReorderRow = { id: string; name: string; partNumber: string; unit: string; available: string; reorderLevel: string };

/**
 * Parts to buy, furthest below their reorder level first. Only parts with a level set: a new
 * garage's starter parts have none and no stock, and would fill the list. Where stock isn't
 * counted, the parts marked Out of Stock (quantities read "0" and aren't shown).
 */
export async function partsToReorder(s: StockScope, q: DbOrTx = db): Promise<{ trackQuantity: boolean; rows: ReorderRow[]; total: number }> {
  const { trackQuantity } = await getInventorySettings(s.garageId, q);
  const due = trackQuantity ? sql`${part.reorderLevel} > 0 and ${available} <= ${part.reorderLevel}` : eq(part.isAvailable, false);
  const rows = await q
    .select({
      id: part.id,
      name: part.name,
      partNumber: part.partNumber,
      unit: part.unit,
      available: trackQuantity ? sql<string>`(${available})::text` : sql<string>`'0'`,
      reorderLevel: sql<string>`(${reorder})::text`,
      total: sql<number>`count(*) over ()::int`,
    })
    .from(part)
    .leftJoin(stockLevel, levelHere(s))
    .where(liveInGarage(part, s.garageId, eq(part.isActive, true), due))
    .orderBy(...(trackQuantity ? [sql`${available} - ${reorder}`] : []), asc(part.name), asc(part.id))
    .limit(OVERVIEW_LIST_LIMIT);
  return { trackQuantity, rows: rows.map((r) => ({ id: r.id, name: r.name, partNumber: r.partNumber, unit: r.unit, available: r.available, reorderLevel: r.reorderLevel })), total: rows[0]?.total ?? 0 };
}

export type IncomingOrder = { id: string; number: string; supplierName: string | null; status: PoStatus; expectedDate: string | null; late: boolean };

/** Placed orders not yet received in full at this branch, earliest expected first, undated last. */
export async function ordersToReceive(s: StockScope, today: string, q: DbOrTx = db): Promise<IncomingOrder[]> {
  const rows = await q
    .select({ id: purchaseOrder.id, number: purchaseOrder.number, supplierName: supplier.name, status: purchaseOrder.status, expectedDate: purchaseOrder.expectedDate })
    .from(purchaseOrder)
    .leftJoin(supplier, and(eq(supplier.id, purchaseOrder.supplierId), eq(supplier.garageId, s.garageId)))
    .where(inGarage(purchaseOrder, s.garageId, eq(purchaseOrder.branchId, s.branchId), inArray(purchaseOrder.status, [...RECEIVABLE_STATUSES])))
    .orderBy(sql`${purchaseOrder.expectedDate} asc nulls last`, asc(purchaseOrder.createdAt))
    .limit(OVERVIEW_LIST_LIMIT);
  return rows.map((r) => ({ ...r, late: r.expectedDate !== null && r.expectedDate < today }));
}
