import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { branch, job, part, purchaseOrder, purchaseOrderLine, stockLevel, stockMovement, stockTransfer, stockTransferLine, supplier, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { unionAll } from "drizzle-orm/pg-core";
import { liveInGarage } from "@bms-carvolf/database/scope";
import type { DbOrTx, Tx } from "../../../server/db/types";
import { lockParts } from "../../../server/inventory/stock";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { OPEN_WO_STATUSES } from "../../job-sheets/service";
import { getInventorySettings } from "../../settings/settings-store";
import { createPurchaseOrder, PurchaseOrderError, type PoActor } from "../purchase-orders/service";
import { OPEN_STATUSES, RECEIVABLE_STATUSES, suggestReorderQty } from "../purchase-orders/schemas";
import { REORDER_LIMIT, type ReorderRow, type ReorderValues } from "./schemas";

/*
 * The reorder list: what a branch should order now.
 *
 * What it will have = available + on open orders − what job cards still wait for. A part is listed
 * when that is at or below its reorder level, or, without a level, when job cards are left short.
 * Goods already sent from another branch count as on order. Orders include drafts: a job card drafts an order for the parts it uses, and a draft made from
 * this list takes its parts off it, so nothing is ordered twice.
 *
 * Garages that don't count stock get the parts marked Out of Stock with no open order.
 */

type Place = { garageId: string; branchId: string };

/** Per part at the branch: still to come, on open orders and on transfers already sent here. */
function onOrderAt(conn: DbOrTx, s: Place) {
  const ordered = conn
    .select({ partId: purchaseOrderLine.partId, quantity: sql<string>`greatest(${purchaseOrderLine.quantityOrdered} - ${purchaseOrderLine.quantityReceived}, 0)`.as("quantity") })
    .from(purchaseOrderLine)
    .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .where(and(eq(purchaseOrder.garageId, s.garageId), eq(purchaseOrder.branchId, s.branchId), inArray(purchaseOrder.status, [...OPEN_STATUSES])));
  const arriving = conn
    .select({ partId: stockTransferLine.partId, quantity: sql<string>`${stockTransferLine.quantity} - ${stockTransferLine.received} - ${stockTransferLine.returned} - ${stockTransferLine.writtenOff}`.as("quantity") })
    .from(stockTransferLine)
    .innerJoin(stockTransfer, eq(stockTransfer.id, stockTransferLine.transferId))
    .where(and(eq(stockTransfer.garageId, s.garageId), eq(stockTransfer.toBranchId, s.branchId), eq(stockTransfer.status, "sent")));
  const both = unionAll(ordered, arriving).as("coming");
  return conn
    .select({ partId: both.partId, quantity: sql<string>`sum(${both.quantity})`.as("on_order") })
    .from(both)
    .groupBy(both.partId);
}

/** Per part at the branch: what open job cards still wait for. */
const waitingAt = (conn: DbOrTx, s: Place) =>
  conn
    .select({ partId: workOrderLine.partId, quantity: sql<string>`sum(${workOrderLine.quantity} - ${workOrderLine.reservedQuantity})`.as("waiting") })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .where(and(eq(workOrder.garageId, s.garageId), eq(job.branchId, s.branchId), inArray(workOrder.status, OPEN_WO_STATUSES), eq(workOrderLine.availability, "pending")))
    .groupBy(workOrderLine.partId);

export type ReorderFilters = { q?: string; category?: string };
export type ReorderList = { rows: ReorderRow[]; total: number; tracked: boolean };

export async function reorderList(conn: DbOrTx, s: Place, f: ReorderFilters = {}): Promise<ReorderList> {
  const tracked = (await getInventorySettings(s.garageId, conn)).trackQuantity;
  const o = onOrderAt(conn, s).as("o");
  const w = waitingAt(conn, s).as("w");
  const available = sql<string>`coalesce(${stockLevel.onHand} - ${stockLevel.reserved}, 0)`;
  const onOrder = sql<string>`coalesce(${o.quantity}, 0)`;
  const waiting = sql<string>`coalesce(${w.quantity}, 0)`;
  const willHave = sql`(${available} + ${onOrder} - ${waiting})`;
  const due = tracked
    ? sql`(${willHave} <= ${part.reorderLevel} or (${waiting} > 0 and ${willHave} < 0))`
    : and(eq(part.isAvailable, false), sql`${onOrder} = 0`);
  const term = f.q ? `%${f.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  const rows = await conn
    .select({
      partId: part.id,
      name: part.name,
      partNumber: part.partNumber,
      category: part.category,
      unit: part.unit,
      reorderLevel: part.reorderLevel,
      maxLevel: part.maxLevel,
      purchasePrice: part.purchasePrice,
      available,
      onOrder,
      waiting,
      total: sql<number>`count(*) over ()::int`,
    })
    .from(part)
    .leftJoin(stockLevel, and(eq(stockLevel.partId, part.id), eq(stockLevel.branchId, s.branchId), eq(stockLevel.garageId, s.garageId)))
    .leftJoin(o, eq(o.partId, part.id))
    .leftJoin(w, eq(w.partId, part.id))
    .where(liveInGarage(part, s.garageId, eq(part.isActive, true), due, f.category ? eq(part.category, f.category) : undefined, term ? or(ilike(part.name, term), ilike(part.partNumber, term)) : undefined))
    // What stops work comes first.
    .orderBy(sql`(${waiting} > 0) desc`, asc(part.name), asc(part.id))
    .limit(REORDER_LIMIT);
  const last = await lastBought(conn, s.garageId, rows.map((r) => r.partId));
  const usable = await conn.select({ id: supplier.id, isDefault: supplier.isDefault }).from(supplier).where(liveInGarage(supplier, s.garageId, eq(supplier.isActive, true)));
  const ids = new Set(usable.map((u) => u.id));
  const fallback = usable.find((u) => u.isDefault)?.id ?? null;
  return {
    tracked,
    total: rows[0]?.total ?? 0,
    rows: rows.map((r) => {
      const l = last.get(r.partId);
      const net = fromMilli(toMilli(r.available) + toMilli(r.onOrder) - toMilli(r.waiting));
      return {
        partId: r.partId,
        name: r.name,
        partNumber: r.partNumber,
        category: r.category,
        unit: r.unit,
        available: tracked ? fromMilli(toMilli(r.available)) : null,
        onOrder: fromMilli(toMilli(r.onOrder)),
        waiting: tracked ? fromMilli(toMilli(r.waiting)) : "0",
        reorderLevel: tracked ? r.reorderLevel : null,
        suggested: tracked ? suggestReorderQty({ available: net, reorderLevel: r.reorderLevel, maxLevel: r.maxLevel }) : null,
        supplierId: l && ids.has(l.supplierId) ? l.supplierId : fallback,
        lastCost: l?.unitCost ?? r.purchasePrice,
      };
    }),
  };
}

/**
 * Who each part last came from and at what price: the latest receipt in the ledger, else the latest
 * order goods came in on (garages that don't count stock have no ledger).
 */
async function lastBought(conn: DbOrTx, garageId: string, partIds: string[]): Promise<Map<string, { supplierId: string; unitCost: number | null }>> {
  const out = new Map<string, { supplierId: string; unitCost: number | null }>();
  if (partIds.length === 0) return out;
  const ordered = await conn
    .selectDistinctOn([purchaseOrderLine.partId], { partId: purchaseOrderLine.partId, supplierId: purchaseOrder.supplierId, unitCost: purchaseOrderLine.unitCost })
    .from(purchaseOrderLine)
    .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .where(and(eq(purchaseOrder.garageId, garageId), inArray(purchaseOrderLine.partId, partIds), inArray(purchaseOrder.status, [...RECEIVABLE_STATUSES, "received"]), sql`${purchaseOrderLine.quantityReceived} > 0`))
    .orderBy(purchaseOrderLine.partId, desc(purchaseOrder.createdAt), desc(purchaseOrder.id));
  const from = sql<string>`case when ${stockMovement.refType} = 'supplier' then ${stockMovement.refId} else ${purchaseOrder.supplierId} end`;
  const received = await conn
    .selectDistinctOn([stockMovement.partId], { partId: stockMovement.partId, supplierId: from, unitCost: stockMovement.unitCost })
    .from(stockMovement)
    .leftJoin(purchaseOrderLine, and(eq(stockMovement.refType, "purchase_order_line"), eq(purchaseOrderLine.id, stockMovement.refId)))
    .leftJoin(purchaseOrder, and(eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId), eq(purchaseOrder.garageId, garageId)))
    .where(and(eq(stockMovement.garageId, garageId), inArray(stockMovement.partId, partIds), eq(stockMovement.reason, "purchase_receipt"), sql`${from} is not null`))
    .orderBy(stockMovement.partId, desc(stockMovement.createdAt), desc(stockMovement.id));
  for (const r of [...ordered, ...received]) out.set(r.partId, { supplierId: r.supplierId, unitCost: r.unitCost });
  return out;
}

/**
 * Draft one order per supplier from ticked lines. The branch is locked, so two people working from
 * the same list take turns, and the second is told which parts are already on an order instead of
 * drafting them again. All or nothing.
 */
export async function draftReorders(tx: Tx, ctx: PoActor, branchId: string, lines: ReorderValues["lines"]): Promise<{ id: string; number: string }[]> {
  const s = { garageId: ctx.garage.id, branchId };
  const [b] = await tx
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.id, branchId), eq(branch.garageId, s.garageId), eq(branch.status, "active"), isNull(branch.deletedAt)))
    .for("update");
  if (!b) throw new PurchaseOrderError("Branch not found.");
  const ids = lines.map((l) => l.partId);
  const now = new Map((await onOrderAt(tx, s)).map((r) => [r.partId, toMilli(r.quantity)]));
  const taken = lines.filter((l) => (now.get(l.partId) ?? 0) > toMilli(l.onOrder)).map((l) => l.partId);
  if (taken.length) {
    const names = await tx.select({ name: part.name }).from(part).where(and(eq(part.garageId, s.garageId), inArray(part.id, taken))).orderBy(asc(part.name));
    const shown = names.slice(0, 5).map((n) => n.name).join(", ");
    throw new PurchaseOrderError(`Ordered since you opened this list: ${shown}${names.length > 5 ? ` and ${names.length - 5} more` : ""}. Nothing was created; check the updated list.`);
  }
  const last = await lastBought(tx, s.garageId, ids);
  const bySupplier = new Map<string, typeof lines>();
  for (const l of lines) bySupplier.set(l.supplierId, [...(bySupplier.get(l.supplierId) ?? []), l]);
  const made: { id: string; number: string }[] = [];
  // One order per supplier, but every part at once.
  await lockParts(tx, s.garageId, ids);
  for (const [supplierId, own] of bySupplier) {
    made.push(
      await createPurchaseOrder(tx, ctx, {
        supplierId,
        branchId,
        notes: null,
        // The last price is this supplier's only if the part last came from them.
        lines: own.map((l) => ({ partId: l.partId, quantity: l.quantity, unitCost: last.get(l.partId)?.supplierId === supplierId ? (last.get(l.partId)!.unitCost ?? undefined) : undefined })),
      }),
    );
  }
  return made;
}
