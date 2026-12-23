import "server-only";
import { and, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { job, part, purchaseOrder, purchaseOrderLine, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import type { GarageContext } from "../../server/auth/session";
import { addJobEvent } from "../jobs/events";
import { fromMilli, toMilli } from "../../lib/quantity";
import {
  cancelPurchaseOrder,
  createPurchaseOrderDraft,
  PurchaseOrderError,
  updateDraftPurchaseOrder,
  type PoLineDraft,
} from "../inventory/purchase-orders/service";

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;

/** Job card statuses whose parts no longer need ordering. */
const NO_ORDER_STATUSES = ["rwr", "cancelled"];

/**
 * Per part: what the job card needs minus what is already committed on placed POs for it. Pure, so the
 * rule is unit-tested: every stocked part line is ordered, in stock or not (a PO replaces what the job uses).
 */
export function partsToOrder(need: Map<string, number>, committed: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [partId, milli] of need) {
    const rest = milli - (committed.get(partId) ?? 0);
    if (rest > 0) out.set(partId, rest);
  }
  return out;
}

export type JobCardPoResult = { id: string; number: string; action: "created" | "updated" | "cancelled" } | null;

/**
 * Keep the job card's draft purchase order in step with its stocked part lines. The caller holds the
 * job card lock. One draft per job card: it is created when a part needs ordering, its lines follow the
 * card while it is a draft, and it is cancelled when nothing is left to order (parts removed, RWR,
 * cancel). Placed POs are never changed; what they carry counts as already ordered.
 *
 * Every job card with stocked part lines gets its draft automatically, with or without a default
 * supplier (without one the draft has no supplier until someone picks it). Automatic calls
 * (manual = false) never fail the job card: if the PO can't be written the visit timeline says why
 * and the Create PO button on the card stays available. Manual calls throw.
 */
export async function syncJobCardPo(tx: Tx, ctx: Actor, woId: string, opts: { manual?: boolean } = {}): Promise<JobCardPoResult> {
  if (opts.manual) return sync(tx, ctx, woId, true);
  try {
    return await sync(tx, ctx, woId, false);
  } catch (e) {
    // The PO service checks supplier, branch and parts before it writes, so nothing is half done here.
    if (!(e instanceof PurchaseOrderError)) throw e;
    const [wo] = await tx.select({ jobId: workOrder.jobId }).from(workOrder).where(and(eq(workOrder.id, woId), eq(workOrder.garageId, ctx.garage.id)));
    if (wo) await addJobEvent(tx, ctx, wo.jobId, "po_not_raised", `Purchase order not updated: ${e.message} Use Create PO on the job card.`, { workOrderId: woId });
    return null;
  }
}

async function sync(tx: Tx, ctx: Actor, woId: string, manual: boolean): Promise<JobCardPoResult> {
  const opts = { manual };
  const g = ctx.garage.id;
  const [wo] = await tx
    .select({ id: workOrder.id, number: workOrder.number, status: workOrder.status, jobId: workOrder.jobId, branchId: job.branchId, jobNumber: job.jobNumber })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .where(and(eq(workOrder.id, woId), eq(workOrder.garageId, g)));
  if (!wo) return null;

  const need = new Map<string, number>();
  const names = new Map<string, string>();
  if (!NO_ORDER_STATUSES.includes(wo.status)) {
    const lines = await tx
      .select({ partId: workOrderLine.partId, quantity: workOrderLine.quantity, description: workOrderLine.description })
      .from(workOrderLine)
      // Parts since deleted from the catalogue can't be ordered.
      .innerJoin(part, and(eq(part.id, workOrderLine.partId), eq(part.garageId, g), isNull(part.deletedAt)))
      .where(and(eq(workOrderLine.workOrderId, wo.id), eq(workOrderLine.kind, "part"), isNotNull(workOrderLine.partId)));
    for (const l of lines) {
      need.set(l.partId!, (need.get(l.partId!) ?? 0) + toMilli(l.quantity));
      names.set(l.partId!, l.description);
    }
  }

  const pos = await tx
    .select({ id: purchaseOrder.id, status: purchaseOrder.status })
    .from(purchaseOrder)
    .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.workOrderId, wo.id), ne(purchaseOrder.status, "cancelled")))
    .orderBy(desc(purchaseOrder.createdAt));
  const draft = pos.find((p) => p.status === "draft") ?? null;
  const poLines = pos.length
    ? await tx
        .select({ poId: purchaseOrderLine.purchaseOrderId, partId: purchaseOrderLine.partId, ordered: purchaseOrderLine.quantityOrdered })
        .from(purchaseOrderLine)
        .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
        .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.workOrderId, wo.id), ne(purchaseOrder.status, "cancelled")))
    : [];
  const committed = new Map<string, number>();
  const inDraft = new Map<string, number>();
  for (const l of poLines) {
    const into = draft && l.poId === draft.id ? inDraft : committed;
    into.set(l.partId, (into.get(l.partId) ?? 0) + toMilli(l.ordered));
  }
  const want = partsToOrder(need, committed);
  const describe = (m: Map<string, number>) => [...m].map(([id, q]) => `${names.get(id) ?? "Part"} × ${fromMilli(q)}`).join(", ");

  if (draft) {
    const [head] = await tx.select().from(purchaseOrder).where(and(eq(purchaseOrder.id, draft.id), eq(purchaseOrder.garageId, g)));
    if (want.size === 0) {
      const r = await cancelPurchaseOrder(tx, ctx, draft.id, `No parts left to order on job card ${wo.number}`);
      await addJobEvent(tx, ctx, wo.jobId, "po_cancelled", `Cancelled draft ${r.number}: no parts left to order`, { workOrderId: wo.id, purchaseOrderId: draft.id });
      return { id: draft.id, number: r.number, action: "cancelled" };
    }
    const same = want.size === inDraft.size && [...want].every(([id, q]) => inDraft.get(id) === q);
    if (same) {
      if (opts.manual) throw new PurchaseOrderError(`Every part on ${wo.number} is already on ${head!.number}.`);
      return null;
    }
    const kept = await tx
      .select({ partId: purchaseOrderLine.partId, unitCost: purchaseOrderLine.unitCost, taxRate: purchaseOrderLine.taxRate })
      .from(purchaseOrderLine)
      .where(eq(purchaseOrderLine.purchaseOrderId, draft.id));
    const costs = new Map(kept.map((k) => [k.partId, k]));
    const lines: PoLineDraft[] = [...want].map(([partId, q]) => {
      const k = costs.get(partId);
      return k ? { partId, quantity: fromMilli(q), unitCost: k.unitCost, taxRate: k.taxRate } : { partId, quantity: fromMilli(q) };
    });
    const r = await updateDraftPurchaseOrder(tx, ctx, draft.id, {
      supplierId: head!.supplierId,
      branchId: head!.branchId,
      expectedDate: head!.expectedDate,
      paymentTermsDays: head!.paymentTermsDays,
      notes: head!.notes,
      lines,
    });
    await addJobEvent(tx, ctx, wo.jobId, "po_updated", `Updated draft ${r.number}: ${describe(want)}`, { workOrderId: wo.id, purchaseOrderId: draft.id });
    return { id: draft.id, number: r.number, action: "updated" };
  }

  if (want.size === 0) {
    if (opts.manual) throw new PurchaseOrderError(`Every part on ${wo.number} is already on a purchase order.`);
    return null;
  }
  // Goes to the garage's default supplier when one is set, otherwise to no supplier (chosen later on the draft).
  const po = await createPurchaseOrderDraft(tx, ctx, {
    branchId: wo.branchId,
    workOrderId: wo.id,
    notes: `For job card ${wo.number} (${wo.jobNumber})`,
    lines: [...want].map(([partId, q]) => ({ partId, quantity: fromMilli(q) })),
  });
  await addJobEvent(tx, ctx, wo.jobId, "po_raised", `Raised ${po.number}: ${describe(want)}`, { workOrderId: wo.id, purchaseOrderId: po.id });
  return { ...po, action: "created" };
}
