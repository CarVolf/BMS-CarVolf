import "server-only";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { job, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { lockStocks, releaseStock, reserveStock } from "../../server/inventory/stock";
import { toMilli } from "../../lib/quantity";
import { OPEN_WO_STATUSES, refreshWorkOrder } from "./service";

/*
 * Track Inventory (set per garage by a CarVolf Super Admin) turns stock quantity tracking on or off. Open job cards hold part
 * lines in one mode's terms, so the switch re-syncs them in the same transaction:
 *
 * - Turning tracking OFF: call BEFORE the setting is written (stock still tracked). Every real
 *   reservation is released, then each unfitted line counts as fully held, so nothing waits for
 *   parts any more.
 * - Turning tracking ON: call AFTER the setting is written. Each unfitted line reserves real stock
 *   again from zero; what isn't in stock goes pending and the job card waits for parts.
 *
 * Fitted (issued) lines are history and are left as they are.
 */
export async function resyncOpenJobCards(tx: Tx, actor: { garageId: string; userId: string }, trackNow: boolean): Promise<number> {
  // The cards first, then their stock, as every job card change does: someone may be finishing one now.
  await tx
    .select({ id: workOrder.id })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, actor.garageId), inArray(workOrder.status, OPEN_WO_STATUSES)))
    .orderBy(asc(workOrder.id))
    .for("update");
  const lines = await tx
    .select({
      id: workOrderLine.id,
      workOrderId: workOrderLine.workOrderId,
      partId: workOrderLine.partId,
      quantity: workOrderLine.quantity,
      reservedQuantity: workOrderLine.reservedQuantity,
      branchId: job.branchId,
    })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .where(
      and(
        eq(workOrder.garageId, actor.garageId),
        inArray(workOrder.status, OPEN_WO_STATUSES),
        isNotNull(workOrderLine.partId),
        inArray(workOrderLine.availability, ["reserved", "pending"]),
      ),
    )
    // Oldest first: when there isn't enough for everyone, the card that has waited longest gets it.
    .orderBy(asc(workOrder.createdAt), asc(workOrder.id), asc(workOrderLine.id))
    .for("update", { of: workOrderLine });

  for (const branchId of [...new Set(lines.map((l) => l.branchId))].sort()) await lockStocks(tx, { garageId: actor.garageId, branchId }, lines.filter((l) => l.branchId === branchId).map((l) => l.partId));

  for (const l of lines) {
    const scope = { garageId: actor.garageId, branchId: l.branchId, partId: l.partId!, userId: actor.userId };
    if (!trackNow) {
      if (toMilli(l.reservedQuantity) > 0) await releaseStock(tx, scope, l.reservedQuantity);
      await tx.update(workOrderLine).set({ reservedQuantity: l.quantity, availability: "reserved" }).where(eq(workOrderLine.id, l.id));
    } else {
      const r = await reserveStock(tx, scope, l.quantity);
      const held = r.heldNow;
      await tx
        .update(workOrderLine)
        .set({ reservedQuantity: held, availability: toMilli(held) >= toMilli(l.quantity) ? "reserved" : "pending" })
        .where(eq(workOrderLine.id, l.id));
    }
  }

  const cards = [...new Set(lines.map((l) => l.workOrderId))];
  for (const id of cards) await refreshWorkOrder(tx, actor.garageId, id);
  return cards.length;
}
