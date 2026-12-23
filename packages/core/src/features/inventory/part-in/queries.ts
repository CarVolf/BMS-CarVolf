import "server-only";
import { and, count, desc, eq, gt, ilike, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../../server/db";
import { part, purchaseOrder, purchaseOrderLine, stockMovement, supplier, user } from "@bms-carvolf/database/schema";
import { requireModule } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { returnedSoFar } from "../supplier-returns/service";
import type { PartInFilters, PartInReason } from "./schemas";

/*
 * Part In: stock that came into the active branch, newest first. Reads stock_movement rows with a
 * positive quantity (the ledger written only by src/server/inventory/stock.ts), with the part,
 * where it came from (a purchase order, or a supplier and bill for parts recorded here) and who.
 */

const recordedSupplier = alias(supplier, "recorded_supplier");

function where(garageId: string, branchId: string, f: PartInFilters): SQL {
  const term = f.q ? `%${f.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  return and(
    eq(stockMovement.garageId, garageId),
    eq(stockMovement.branchId, branchId),
    gt(stockMovement.quantity, "0"),
    f.reason ? eq(stockMovement.reason, f.reason) : undefined,
    f.days ? sql`${stockMovement.createdAt} >= now() - make_interval(days => ${f.days})` : undefined,
    term ? or(ilike(part.name, term), ilike(part.partNumber, term), ilike(stockMovement.note, term), ilike(purchaseOrder.number, term), ilike(recordedSupplier.name, term)) : undefined,
  )!;
}

function base() {
  return db
    .select({
      id: stockMovement.id,
      at: stockMovement.createdAt,
      reason: stockMovement.reason,
      quantity: stockMovement.quantity,
      unitCost: stockMovement.unitCost,
      note: stockMovement.note,
      partId: part.id,
      partName: part.name,
      partNumber: part.partNumber,
      unit: part.unit,
      poId: purchaseOrder.id,
      poNumber: purchaseOrder.number,
      supplierName: sql<string | null>`coalesce(${recordedSupplier.name}, ${supplier.name})`,
      by: user.name,
      refType: stockMovement.refType,
    })
    .from(stockMovement)
    .innerJoin(part, and(eq(part.id, stockMovement.partId), eq(part.garageId, stockMovement.garageId)))
    .leftJoin(purchaseOrderLine, and(eq(stockMovement.refType, "purchase_order_line"), eq(purchaseOrderLine.id, stockMovement.refId)))
    .leftJoin(purchaseOrder, and(eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId), eq(purchaseOrder.garageId, stockMovement.garageId)))
    .leftJoin(supplier, and(eq(supplier.id, purchaseOrder.supplierId), eq(supplier.garageId, stockMovement.garageId)))
    .leftJoin(recordedSupplier, and(eq(stockMovement.refType, "supplier"), eq(recordedSupplier.id, stockMovement.refId), eq(recordedSupplier.garageId, stockMovement.garageId)))
    .leftJoin(user, eq(user.id, stockMovement.createdBy));
}

export type PartInRow = {
  id: string;
  at: Date;
  reason: PartInReason;
  quantity: string;
  unitCost: number | null;
  /** quantity × unit cost in paise; null when the cost wasn't recorded. */
  value: number | null;
  note: string | null;
  partId: string;
  partName: string;
  partNumber: string;
  unit: string;
  poId: string | null;
  poNumber: string | null;
  supplierName: string | null;
  by: string | null;
  /** What can still go back to the supplier; null when this entry can't be returned from here. */
  returnable: string | null;
};

export async function listPartIn(params: ListParams, f: PartInFilters): Promise<{ rows: PartInRow[]; total: number }> {
  const ctx = await requireModule("inventory");
  const w = where(ctx.garage.id, ctx.branch.id, f);
  const [rows, [t]] = await Promise.all([
    base().where(w).orderBy(desc(stockMovement.createdAt), desc(stockMovement.id)).limit(params.size).offset(offsetOf(params)),
    db
      .select({ n: count() })
      .from(stockMovement)
      .innerJoin(part, and(eq(part.id, stockMovement.partId), eq(part.garageId, stockMovement.garageId)))
      .leftJoin(purchaseOrderLine, and(eq(stockMovement.refType, "purchase_order_line"), eq(purchaseOrderLine.id, stockMovement.refId)))
      .leftJoin(purchaseOrder, and(eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId), eq(purchaseOrder.garageId, stockMovement.garageId)))
      .leftJoin(recordedSupplier, and(eq(stockMovement.refType, "supplier"), eq(recordedSupplier.id, stockMovement.refId), eq(recordedSupplier.garageId, stockMovement.garageId)))
      .where(w),
  ]);
  // Bought without an order, from a named supplier. What came on an order goes back from the order.
  const bought = (r: (typeof rows)[number]) => r.refType === "supplier" && r.reason === "purchase_receipt";
  const back = await returnedSoFar(db, ctx.garage.id, "stockMovementId", rows.filter(bought).map((r) => r.id));
  return {
    rows: rows.map((r) => ({
      ...r,
      returnable: bought(r) ? fromMilli(toMilli(r.quantity) - (back.get(r.id) ?? 0)) : null,
      reason: r.reason as PartInReason,
      value: r.unitCost == null ? null : Math.round((toMilli(r.quantity) * r.unitCost) / 1000),
    })),
    total: t?.n ?? 0,
  };
}

/** This month at the branch: entries, value at recorded cost, and how many came from purchase orders. */
export async function partInStats() {
  const ctx = await requireModule("inventory");
  const monthStart = sql`date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`;
  const [r] = await db
    .select({
      entries: count(),
      value: sql<string>`coalesce(sum(round(${stockMovement.quantity} * coalesce(${stockMovement.unitCost}, 0))), 0)::text`,
      fromPo: sql<number>`count(*) filter (where ${stockMovement.refType} = 'purchase_order_line')`.mapWith(Number),
      recorded: sql<number>`count(*) filter (where ${stockMovement.refType} = 'supplier' or (${stockMovement.reason} = 'purchase_receipt' and ${stockMovement.refType} is null))`.mapWith(Number),
    })
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.garageId, ctx.garage.id),
        eq(stockMovement.branchId, ctx.branch.id),
        gt(stockMovement.quantity, "0"),
        sql`${stockMovement.createdAt} >= ${monthStart}`,
      ),
    );
  return { entries: r?.entries ?? 0, value: Number(r?.value ?? 0), fromPo: r?.fromPo ?? 0, recorded: r?.recorded ?? 0 };
}
