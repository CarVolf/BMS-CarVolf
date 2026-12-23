import "server-only";
import { insurerHold } from "../claims/hold";
import { withPanel } from "../../config/body-panels";
import { requestPoints } from "./requests";
import { and, asc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { bay, garageService, job, part, workOrder, workOrderLine, workOrderTask } from "@bms-carvolf/database/schema";

import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { addJobEvent } from "../jobs/events";
import { syncJobCardPo } from "./job-card-po";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { readBatches } from "../../server/inventory/batches";
import { ExpiredStockError, lockParts, lockStocks, issueReservedStock, issueShortStock, releaseStock, reserveStock } from "../../server/inventory/stock";
import { documentTotals, lineAmounts } from "../../lib/money";
import { fromMilli, toMilli } from "../../lib/quantity";
import type { GarageContext } from "../../server/auth/session";
import { inBranches, LINE_OFF_AT_BRANCH, lineOffAt, scopeOf, someLineOff, type RecordScope } from "../../server/db/record-scope";

/*
 * Job card (work_order) core: creation, priced lines with stock reservation, and syncing a
 * sheet to an approved estimate. Every function runs in the caller's transaction and locks
 * the work_order row it changes. Stock only moves through src/server/inventory/stock.ts.
 *
 * Part lines: reserved_quantity ≤ quantity is what stock_level.reserved holds for the line.
 *   availability = issued   once fitted (ledger: used_in_service)
 *                = reserved when reserved_quantity = quantity
 *                = pending  when short (sheet → awaiting_parts; a PO can be raised)
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;
export type WorkOrderRow = typeof workOrder.$inferSelect;
export type WorkOrderStatus = WorkOrderRow["status"];
export type LineKind = (typeof workOrderLine.kind.enumValues)[number];

export class WorkOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkOrderError";
  }
}

/** Statuses in which the sheet is still being worked on (lines and tasks can change). */
export const OPEN_WO_STATUSES: WorkOrderStatus[] = ["received", "in_progress", "awaiting_parts", "paused"];
const CLOSED_WO_STATUSES: WorkOrderStatus[] = ["delivered", "rwr", "cancelled"];

export type PricedLineDraft = {
  kind: LineKind;
  garageServiceId?: string | null;
  partId?: string | null;
  description: string;
  hsnSac?: string | null;
  /** Decimal string. */
  quantity: string;
  unit?: string | null;
  /** Paise, before tax. */
  unitPrice: number;
  /** Paise, whole line. */
  discount?: number;
  /** Basis points. */
  taxRate: number;
  /** Parts only: covered by warranty. The line is saved at 0, whatever price came with it. */
  underWarranty?: boolean;
  /** Body Shop lines from an estimate: the line's lasting reference, its panel and what is done. */
  lineRef?: string | null;
  panel?: string | null;
  bodyAction?: string | null;
};

export type TaskDraft = {
  title: string;
  action?: string | null;
  estimatedMinutes?: number | null;
  sourceInspectionItemId?: string | null;
};

/** Amounts for a priced line (taxable, tax, total in paise). */
export function priceLine(l: Pick<PricedLineDraft, "quantity" | "unitPrice" | "discount" | "taxRate">, withGst = true) {
  const a = lineAmounts({ quantity: toMilli(l.quantity) / 1000, unitPrice: l.unitPrice, discount: l.discount ?? 0, taxRate: withGst ? l.taxRate : 0 });
  return { taxableAmount: a.taxableAmount, taxAmount: a.taxAmount, total: a.total };
}

/** What makes two lines the same work: the part, the catalogue service, or the kind and name. */
export function lineKey(l: { kind: string; partId?: string | null; garageServiceId?: string | null; description: string }) {
  if (l.partId) return `part:${l.partId}`;
  if (l.garageServiceId) return `svc:${l.garageServiceId}`;
  return `${l.kind}:${l.description.trim().toLowerCase()}`;
}

/** Locks the record for this change. `scope`: the caller's context (garage and branches) or a garage id (record-scope.ts). */
export async function lockWorkOrder(tx: Tx, scope: RecordScope, id: string): Promise<WorkOrderRow> {
  const { garageId, branchIds } = scopeOf(scope);
  const [row] = await tx
    .select()
    .from(workOrder)
    .where(
      and(
        eq(workOrder.id, id),
        eq(workOrder.garageId, garageId),
        // A job card's branch is its visit's branch.
        branchIds === null
          ? undefined
          : inArray(workOrder.jobId, tx.select({ id: job.id }).from(job).where(and(eq(job.garageId, garageId), inBranches(job.branchId, branchIds)))),
      ),
    )
    .for("update");
  if (!row) throw new WorkOrderError("This job card no longer exists.");
  if (someLineOff(scope)) {
    const [visit] = await tx.select({ branchId: job.branchId, productKey: job.productKey }).from(job).where(and(eq(job.id, row.jobId), eq(job.garageId, garageId)));
    if (visit && lineOffAt(scope, visit.branchId, visit.productKey)) throw new WorkOrderError(LINE_OFF_AT_BRANCH);
  }
  return row;
}

/** The job's current (not cancelled/RWR) sheet, if any. A visit has at most one. */
export async function findWorkOrderForJob(tx: Tx, garageId: string, jobId: string) {
  const [row] = await tx
    .select({ id: workOrder.id, number: workOrder.number, status: workOrder.status })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, garageId), eq(workOrder.jobId, jobId), notInArray(workOrder.status, ["cancelled", "rwr"])))
    .limit(1);
  return row ?? null;
}

async function jobBranch(tx: Tx, garageId: string, jobId: string) {
  const [row] = await tx.select({ branchId: job.branchId, jobNumber: job.jobNumber, complaint: job.complaint }).from(job).where(and(eq(job.id, jobId), eq(job.garageId, garageId)));
  if (!row) throw new WorkOrderError("Job not found.");
  return row;
}

/** Check parts and services belong to the garage; fill HSN/SAC and unit from the catalogue. The caller has locked the parts. */
async function resolveCatalogue(tx: Tx, garageId: string, lines: PricedLineDraft[]) {
  const partIds = [...new Set(lines.map((l) => l.partId).filter((x): x is string => !!x))];
  const svcIds = [...new Set(lines.map((l) => l.garageServiceId).filter((x): x is string => !!x))];
  const parts = partIds.length
    ? await tx
        .select({ id: part.id, hsnCode: part.hsnCode, unit: part.unit, name: part.name })
        .from(part)
        .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), inArray(part.id, partIds)))
    : [];
  const svcs = svcIds.length
    ? await tx
        .select({ id: garageService.id, sacCode: garageService.sacCode })
        .from(garageService)
        .where(and(eq(garageService.garageId, garageId), inArray(garageService.id, svcIds)))
    : [];
  const pById = new Map(parts.map((p) => [p.id, p]));
  const sById = new Map(svcs.map((s) => [s.id, s]));
  return lines.map((l) => {
    if (!l.description.trim()) throw new WorkOrderError("Every line needs a description.");
    if (!Number.isInteger(l.unitPrice) || l.unitPrice < 0) throw new WorkOrderError(`Price for ${l.description} isn't valid.`);
    let q: number;
    try {
      q = toMilli(l.quantity);
    } catch {
      throw new WorkOrderError(`Quantity for ${l.description} isn't a number.`);
    }
    if (q <= 0) throw new WorkOrderError(`Quantity for ${l.description} must be more than zero.`);
    const p = l.partId ? pById.get(l.partId) : undefined;
    if (l.partId && !p) throw new WorkOrderError(`${l.description} isn't in the parts catalogue.`);
    const s = l.garageServiceId ? sById.get(l.garageServiceId) : undefined;
    if (l.garageServiceId && !s) throw new WorkOrderError(`${l.description} isn't in the service catalogue.`);
    const kind = l.partId ? ("part" as const) : l.kind;
    const underWarranty = kind === "part" && l.underWarranty === true;
    return {
      ...l,
      ...(underWarranty ? { unitPrice: 0, discount: 0 } : {}),
      underWarranty,
      quantity: fromMilli(q),
      description: l.description.trim(),
      hsnSac: l.hsnSac ?? p?.hsnCode ?? s?.sacCode ?? null,
      unit: l.unit ?? p?.unit ?? "nos",
      kind,
    };
  });
}

/** A typed quantity in thousandths, or 0 when it isn't one (resolveCatalogue says so). */
function quantityOf(l: Pick<PricedLineDraft, "quantity">): number {
  try {
    return toMilli(l.quantity);
  } catch {
    return 0;
  }
}

/** Reserve stock for a part line; returns the reserved quantity and availability. */
async function holdForLine(tx: Tx, ctx: Actor, branchId: string, partId: string, quantity: string, alreadyReserved = "0") {
  const want = toMilli(quantity) - toMilli(alreadyReserved);
  if (want <= 0) return { reservedQuantity: fromMilli(toMilli(quantity)), availability: "reserved" as const };
  const r = await reserveStock(tx, { garageId: ctx.garage.id, branchId, partId, userId: ctx.user.id }, fromMilli(want));
  const reserved = toMilli(alreadyReserved) + toMilli(r.heldNow);
  return {
    reservedQuantity: fromMilli(reserved),
    availability: reserved >= toMilli(quantity) ? ("reserved" as const) : ("pending" as const),
  };
}

/** Save lines and reserve their parts. The caller has taken every part on the card (lockParts). */
async function insertLines(tx: Tx, ctx: Actor, wo: { id: string; branchId: string }, lines: Awaited<ReturnType<typeof resolveCatalogue>>, startOrder: number) {
  await lockStocks(tx, { garageId: ctx.garage.id, branchId: wo.branchId }, lines.map((l) => l.partId));
  let order = startOrder;
  for (const l of lines) {
    const amounts = priceLine(l);
    const hold = l.partId ? await holdForLine(tx, ctx, wo.branchId, l.partId, l.quantity) : null;
    await tx.insert(workOrderLine).values({
      workOrderId: wo.id,
      kind: l.kind,
      garageServiceId: l.garageServiceId ?? null,
      partId: l.partId ?? null,
      description: l.description,
      hsnSac: l.hsnSac,
      quantity: l.quantity,
      unit: l.unit,
      unitPrice: l.unitPrice,
      discount: l.discount ?? 0,
      taxRate: l.taxRate,
      ...amounts,
      availability: hold?.availability ?? null,
      reservedQuantity: hold?.reservedQuantity ?? "0",
      underWarranty: l.underWarranty,
      lineRef: l.lineRef ?? null,
      panel: l.panel ?? null,
      bodyAction: l.bodyAction ?? null,
      sortOrder: order++,
    });
  }
}

/**
 * Recompute the sheet's estimated total and move it in or out of awaiting_parts depending on
 * whether any part line is short.
 */
export async function refreshWorkOrder(tx: Tx, garageId: string, woId: string): Promise<{ status: WorkOrderStatus; pending: number; estimatedTotal: number }> {
  const [wo] = await tx.select({ status: workOrder.status, startedAt: workOrder.startedAt }).from(workOrder).where(and(eq(workOrder.id, woId), eq(workOrder.garageId, garageId)));
  if (!wo) throw new WorkOrderError("This job card no longer exists.");
  const lines = await tx
    .select({ quantity: workOrderLine.quantity, unitPrice: workOrderLine.unitPrice, discount: workOrderLine.discount, taxRate: workOrderLine.taxRate, availability: workOrderLine.availability })
    .from(workOrderLine)
    .where(eq(workOrderLine.workOrderId, woId));
  const totals = documentTotals(lines.map((l) => ({ quantity: toMilli(l.quantity) / 1000, unitPrice: l.unitPrice, discount: l.discount, taxRate: l.taxRate })));
  const pending = lines.filter((l) => l.availability === "pending").length;
  let status = wo.status;
  if (pending > 0 && (status === "received" || status === "in_progress")) status = "awaiting_parts";
  if (pending === 0 && status === "awaiting_parts") status = wo.startedAt ? "in_progress" : "received";
  await tx.update(workOrder).set({ status, estimatedTotal: totals.total, updatedAt: sql`now()` }).where(eq(workOrder.id, woId));
  return { status, pending, estimatedTotal: totals.total };
}

export type CreateWorkOrderInput = {
  jobId: string;
  source: WorkOrderRow["source"];
  sourceInspectionId?: string | null;
  sourceEstimateId?: string | null;
  engineerStaffId?: string | null;
  bayId?: string | null;
  instructions?: string | null;
  expectedDeliveryAt?: Date | null;
  tasks: TaskDraft[];
  lines: PricedLineDraft[];
};

/**
 * Create the visit's job card with its tasks and lines, reserving stock for parts. Throws if
 * the job already has one (callers update it with syncWorkOrderLines / addWorkOrderLines).
 * Does not move the job stage; callers do that with setJobStage in the same transaction.
 */
export async function createWorkOrder(tx: Tx, ctx: Actor, input: CreateWorkOrderInput): Promise<{ id: string; number: string; status: WorkOrderStatus; pending: number }> {
  const g = ctx.garage.id;
  const j = await jobBranch(tx, g, input.jobId);
  const existing = await findWorkOrderForJob(tx, g, input.jobId);
  if (existing) throw new WorkOrderError(`${j.jobNumber} already has job card ${existing.number}.`);
  const hold = await insurerHold(tx, g, input.jobId);
  if (hold) throw new WorkOrderError(hold);
  await lockParts(tx, g, input.lines.map((l) => l.partId));
  const lines = await resolveCatalogue(tx, g, input.lines);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "work_order" });
  // No bay chosen: the branch's first active bay (Bay 1); it can be changed under Assign To.
  let bayId = input.bayId ?? null;
  if (!bayId) {
    const [first] = await tx
      .select({ id: bay.id })
      .from(bay)
      .where(and(eq(bay.garageId, g), eq(bay.branchId, j.branchId), eq(bay.isActive, true)))
      .orderBy(asc(bay.sortOrder), asc(bay.name))
      .limit(1);
    bayId = first?.id ?? null;
  }
  const [wo] = await tx
    .insert(workOrder)
    .values({
      garageId: g,
      jobId: input.jobId,
      number,
      source: input.source,
      sourceInspectionId: input.sourceInspectionId ?? null,
      sourceEstimateId: input.sourceEstimateId ?? null,
      engineerStaffId: input.engineerStaffId ?? null,
      bayId,
      instructions: input.instructions ?? null,
      expectedDeliveryAt: input.expectedDeliveryAt ?? null,
    })
    .returning({ id: workOrder.id });
  const woId = wo!.id;
  // The Service Request points come first as tasks, then the caller's (services, inspection items).
  // Same title twice (a request point and a service of that name) is one task.
  const seen = new Set<string>();
  const tasks: TaskDraft[] = [...requestPoints(j.complaint).map((title) => ({ title })), ...input.tasks].filter((t) => {
    const key = t.title.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (tasks.length) {
    await tx.insert(workOrderTask).values(
      tasks.map((t, i) => ({
        workOrderId: woId,
        title: t.title,
        action: t.action ?? null,
        estimatedMinutes: t.estimatedMinutes ?? null,
        sourceInspectionItemId: t.sourceInspectionItemId ?? null,
        sortOrder: i,
      })),
    );
  }
  await insertLines(tx, ctx, { id: woId, branchId: j.branchId }, lines, 0);
  const r = await refreshWorkOrder(tx, g, woId);
  await syncJobCardPo(tx, ctx, woId);
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "work_order",
    entityId: woId,
    summary: `Opened job card ${number} for ${j.jobNumber} (${input.tasks.length} ${input.tasks.length === 1 ? "task" : "tasks"}, ${lines.length} ${lines.length === 1 ? "line" : "lines"})`,
  });
  return { id: woId, number, status: r.status, pending: r.pending };
}

function assertEditable(wo: WorkOrderRow) {
  if (wo.isLocked) throw new WorkOrderError(`${wo.number} is locked. Reopen it to change services or parts.`);
  if (CLOSED_WO_STATUSES.includes(wo.status)) throw new WorkOrderError(`${wo.number} is closed.`);
}

/** Add lines to an open sheet (reserving stock for parts) and optional tasks. */
export async function addWorkOrderLines(tx: Tx, ctx: Actor, woId: string, input: { lines: PricedLineDraft[]; tasks?: TaskDraft[] }) {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  assertEditable(wo);
  const j = await jobBranch(tx, g, wo.jobId);
  // All of the card's parts with the new ones: its draft order lists them all again.
  await lockParts(tx, g, [...input.lines.map((l) => l.partId), ...(await partsOn(tx, woId))]);
  const lines = await resolveCatalogue(tx, g, input.lines);
  const [{ max } = { max: -1 }] = await tx
    .select({ max: sql<number>`coalesce(max(${workOrderLine.sortOrder}), -1)` })
    .from(workOrderLine)
    .where(eq(workOrderLine.workOrderId, woId));
  await insertLines(tx, ctx, { id: woId, branchId: j.branchId }, lines, Number(max) + 1);
  if (input.tasks?.length) {
    const [{ maxT } = { maxT: -1 }] = await tx
      .select({ maxT: sql<number>`coalesce(max(${workOrderTask.sortOrder}), -1)` })
      .from(workOrderTask)
      .where(eq(workOrderTask.workOrderId, woId));
    await tx.insert(workOrderTask).values(
      input.tasks.map((t, i) => ({ workOrderId: woId, title: t.title, action: t.action ?? null, estimatedMinutes: t.estimatedMinutes ?? null, sortOrder: Number(maxT) + 1 + i })),
    );
  }
  const r = await refreshWorkOrder(tx, g, woId);
  if (lines.some((l) => l.partId)) await syncJobCardPo(tx, ctx, woId);
  return r;
}

/** Remove an un-issued line, giving back its reservation. */
export async function removeWorkOrderLine(tx: Tx, ctx: Actor, woId: string, lineId: string) {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  assertEditable(wo);
  const [line] = await tx.select().from(workOrderLine).where(and(eq(workOrderLine.id, lineId), eq(workOrderLine.workOrderId, woId)));
  if (!line) throw new WorkOrderError("That line is no longer on the job card.");
  if (line.availability === "issued") throw new WorkOrderError(`${line.description} has been fitted and can't be removed.`);
  let freed: { branchId: string; waiting: Awaited<ReturnType<typeof lockSheetsWaitingFor>> } | null = null;
  if (line.partId && toMilli(line.reservedQuantity) > 0) {
    const j = await jobBranch(tx, g, wo.jobId);
    // Other cards waiting on this part get what this line gave back (locked before the stock row).
    freed = { branchId: j.branchId, waiting: await lockSheetsWaitingFor(tx, g, j.branchId, [line.partId], [woId], await partsOn(tx, woId)) };
    await releaseStock(tx, { garageId: g, branchId: j.branchId, partId: line.partId, userId: ctx.user.id }, line.reservedQuantity);
  }
  await tx.delete(workOrderLine).where(eq(workOrderLine.id, lineId));
  if (freed && line.lineRef) await retryPendingParts(tx, ctx, woId); // the same part for another panel
  if (freed) await fillWaitingSheets(tx, ctx, freed.waiting, `${line.description} was removed from ${wo.number}`);
  const r = await refreshWorkOrder(tx, g, woId);
  if (line.partId) await syncJobCardPo(tx, ctx, woId);
  return r;
}

/**
 * How card lines and estimate lines find each other. Without a reference (every Garage job) it is the
 * same work, as it always was.
 *
 * Body Shop lines carry a lasting reference and match by it first, so "Paint" on two panels stays two
 * lines. An estimate line the card doesn't know then takes over a card line of the same work that has
 * no estimate line: one opened or added before the estimate, or one that left the estimate and came
 * back, which must not be billed twice when it is already fitted. Charged lines go before ones under
 * warranty. What is left over stays (`kept`) while its work is on the estimate, if it was added by hand
 * or is under warranty; a charged line that came from the estimate goes when the estimate drops it.
 */
function matchLines(current: (typeof workOrderLine.$inferSelect)[], desired: PricedLineDraft[]) {
  const wanted = (l: PricedLineDraft) => (l.lineRef ? `ref:${l.lineRef}` : lineKey(l));
  if (!desired.some((l) => l.lineRef)) return { wanted, held: lineKey, kept: () => false };
  const wantedRefs = new Set(desired.map((l) => l.lineRef));
  const known = new Set(current.map((l) => l.lineRef));
  const keys = new Map<string, string>(current.map((l) => [l.id, l.lineRef ? `ref:${l.lineRef}` : lineKey(l)]));
  const free = current.filter((l) => !l.lineRef || !wantedRefs.has(l.lineRef)).sort((a, b) => Number(a.underWarranty) - Number(b.underWarranty));
  for (const l of desired) {
    if (!l.lineRef || known.has(l.lineRef)) continue;
    const at = free.findIndex((c) => lineKey(c) === lineKey(l));
    if (at >= 0) keys.set(free.splice(at, 1)[0]!.id, wanted(l));
  }
  const work = new Set(desired.map(lineKey));
  const kept = new Set(free.filter((l) => (l.underWarranty || !l.lineRef) && work.has(lineKey(l))).map((l) => l.id));
  return { wanted, held: (l: (typeof current)[number]) => keys.get(l.id)!, kept: (l: (typeof current)[number]) => kept.has(l.id) };
}

/**
 * Make the sheet's lines match an approved estimate. Lines match by part, catalogue service or
 * description. Matching lines take the new quantity and price (reservations grow or shrink);
 * new lines are added; un-issued lines the estimate dropped are removed. Fitted (issued) lines
 * stay. Tasks are added for new service and labour lines. A line under warranty stays free: it
 * takes the estimate's quantity, never its price.
 */
export async function syncWorkOrderLines(tx: Tx, ctx: Actor, woId: string, desired: PricedLineDraft[]) {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  assertEditable(wo);
  const j = await jobBranch(tx, g, wo.jobId);
  const current = await tx.select().from(workOrderLine).where(eq(workOrderLine.workOrderId, woId)).orderBy(asc(workOrderLine.sortOrder));
  const { wanted, held, kept } = matchLines(current, desired);
  // The same work can be on the card more than once. The estimate prices the first charged line, its own:
  // lines added by hand come after it and keep what was typed, and one under warranty stays free.
  const byKey = new Map<string, (typeof current)[number]>();
  for (const l of [...current].sort((a, b) => Number(a.underWarranty) - Number(b.underWarranty))) if (!byKey.has(held(l))) byKey.set(held(l), l);
  const seen = new Set<string>();
  const scope = (partId: string) => ({ garageId: g, branchId: j.branchId, partId, userId: ctx.user.id });
  // Parts whose reservation shrinks or goes: lock the other cards waiting on them first.
  const wantQ = new Map(desired.map((l) => [wanted(l), quantityOf(l)]));
  const freeing = current.filter((l) => {
    if (!l.partId || l.availability === "issued" || toMilli(l.reservedQuantity) <= 0 || kept(l)) return false;
    const q = wantQ.get(held(l));
    return q === undefined || q < toMilli(l.reservedQuantity);
  });
  const waiting = await lockSheetsWaitingFor(tx, g, j.branchId, freeing.map((l) => l.partId), [woId], [...desired.map((l) => l.partId ?? null), ...current.map((l) => l.partId)]);
  const want = await resolveCatalogue(tx, g, desired);
  const added: typeof want = [];

  for (const l of want) {
    const key = wanted(l);
    seen.add(key);
    const existing = byKey.get(key);
    if (!existing) {
      added.push(l);
      continue;
    }
    let reservedQuantity = existing.reservedQuantity;
    let availability = existing.availability;
    if (existing.partId && existing.availability !== "issued") {
      const newQ = toMilli(l.quantity);
      const held = toMilli(existing.reservedQuantity);
      if (newQ < held) {
        await releaseStock(tx, scope(existing.partId), fromMilli(held - newQ));
        reservedQuantity = fromMilli(newQ);
        availability = "reserved";
      } else {
        const hold = await holdForLine(tx, ctx, j.branchId, existing.partId, l.quantity, existing.reservedQuantity);
        reservedQuantity = hold.reservedQuantity;
        availability = hold.availability;
      }
    } else if (existing.availability === "issued" && toMilli(l.quantity) < toMilli(existing.quantity)) {
      throw new WorkOrderError(`${existing.description} has been fitted; its quantity can't go below ${existing.quantity}.`);
    }
    const price = existing.underWarranty ? { unitPrice: 0, discount: 0 } : { unitPrice: l.unitPrice, discount: l.discount ?? 0 };
    await tx
      .update(workOrderLine)
      .set({ quantity: l.quantity, ...price, taxRate: l.taxRate, description: l.description, ...(l.lineRef ? { lineRef: l.lineRef, panel: l.panel ?? null, bodyAction: l.bodyAction ?? null } : {}), ...priceLine({ ...l, ...price }), reservedQuantity, availability })
      .where(eq(workOrderLine.id, existing.id));
  }

  for (const l of current) {
    if (seen.has(held(l)) || kept(l) || l.availability === "issued") continue;
    if (l.partId && toMilli(l.reservedQuantity) > 0) await releaseStock(tx, scope(l.partId), l.reservedQuantity);
    await tx.delete(workOrderLine).where(eq(workOrderLine.id, l.id));
  }
  // The same part can wait on another panel of this card: what one gives back goes there before other cards.
  if (freeing.some((l) => l.lineRef)) await retryPendingParts(tx, ctx, woId);
  if (freeing.length) await fillWaitingSheets(tx, ctx, waiting, `${wo.number} was updated`);

  if (added.length) {
    const maxOrder = current.reduce((m, l) => Math.max(m, l.sortOrder), -1);
    await insertLines(tx, ctx, { id: woId, branchId: j.branchId }, added, maxOrder + 1);
    const newTasks = added.filter((l) => l.kind === "service" || l.kind === "labour");
    if (newTasks.length) {
      const [{ maxT } = { maxT: -1 }] = await tx
        .select({ maxT: sql<number>`coalesce(max(${workOrderTask.sortOrder}), -1)` })
        .from(workOrderTask)
        .where(eq(workOrderTask.workOrderId, woId));
      await tx.insert(workOrderTask).values(newTasks.map((l, i) => ({ workOrderId: woId, title: withPanel(l.description, l.panel), sortOrder: Number(maxT) + 1 + i })));
    }
  }
  const r = await refreshWorkOrder(tx, g, woId);
  await syncJobCardPo(tx, ctx, woId);
  return r;
}

/** Try again to reserve pending part lines (e.g. after a PO receipt). Returns lines now fully held. */
export async function retryPendingParts(tx: Tx, ctx: Actor, woId: string): Promise<number> {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  if (CLOSED_WO_STATUSES.includes(wo.status)) return 0;
  const j = await jobBranch(tx, g, wo.jobId);
  const pending = await tx
    .select()
    .from(workOrderLine)
    .where(and(eq(workOrderLine.workOrderId, woId), eq(workOrderLine.availability, "pending")));
  await lockStocks(tx, { garageId: g, branchId: j.branchId }, pending.map((l) => l.partId));
  let filled = 0;
  for (const l of pending) {
    const hold = await holdForLine(tx, ctx, j.branchId, l.partId!, l.quantity, l.reservedQuantity);
    if (hold.availability === "reserved") filled++;
    await tx.update(workOrderLine).set(hold).where(eq(workOrderLine.id, l.id));
  }
  await refreshWorkOrder(tx, g, woId);
  return filled;
}

/**
 * Choose the batch a part comes from first, or go back to the earliest expiry (null). An expired
 * batch, or letting any expired stock be used, needs a reason; the caller has checked who may give one.
 */
export async function setLineBatch(tx: Tx, ctx: Actor, woId: string, lineId: string, v: { batchId: string | null; expiredReason?: string }): Promise<{ description: string }> {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  assertEditable(wo);
  const j = await jobBranch(tx, g, wo.jobId);
  const [line] = await tx
    .select({ line: workOrderLine, keeps: part.trackBatches })
    .from(workOrderLine)
    .innerJoin(part, and(eq(part.id, workOrderLine.partId), eq(part.garageId, g)))
    .where(and(eq(workOrderLine.id, lineId), eq(workOrderLine.workOrderId, woId)));
  if (!line) throw new WorkOrderError("That part is no longer on the job card.");
  if (line.line.availability === "issued") throw new WorkOrderError(`${line.line.description} has already been fitted.`);
  if (!BATCHES_ENABLED || !line.keeps) throw new WorkOrderError(`${line.line.description} doesn't keep batches.`);
  let label = "the earliest expiry";
  if (v.batchId) {
    const batch = (await readBatches(tx, { garageId: g, branchId: j.branchId, partId: line.line.partId! })).find((b) => b.id === v.batchId);
    if (!batch || batch.onHand <= 0) throw new WorkOrderError("That batch isn't in stock at this branch any more.");
    if (batch.expired && !v.expiredReason) throw new WorkOrderError("That batch has expired. Give a reason for using it.");
    label = batch.batchNo ? `batch ${batch.batchNo}` : "the unnumbered batch";
  }
  await tx.update(workOrderLine).set({ batchId: v.batchId, expiredReason: v.expiredReason ?? null }).where(eq(workOrderLine.id, lineId));
  const summary = `${line.line.description} on ${wo.number} will use ${label}${v.expiredReason ? `; expired stock allowed: ${v.expiredReason}` : ""}`;
  // Letting expired stock onto a car belongs on the visit's own record too.
  if (v.expiredReason) await addJobEvent(tx, ctx, wo.jobId, "expired_allowed", summary, { workOrderId: woId, lineId, batchId: v.batchId });
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: woId, summary, before: { batchId: line.line.batchId, expiredReason: line.line.expiredReason }, after: v });
  return { description: line.line.description };
}

/** Fit every fully reserved part line: stock leaves the store (ledger: used_in_service). */
export async function issueReservedParts(tx: Tx, ctx: Actor, woId: string): Promise<number> {
  const g = ctx.garage.id;
  const wo = await lockWorkOrder(tx, ctx, woId);
  const j = await jobBranch(tx, g, wo.jobId);
  // Pending parts too: a force close fits those right after, in the same transaction.
  // Every part on the card first: without QC, the draft invoice made next lists fitted ones too.
  await lockParts(tx, g, await partsOn(tx, woId));
  const toFit = await tx.select().from(workOrderLine).where(and(eq(workOrderLine.workOrderId, woId), inArray(workOrderLine.availability, ["reserved", "pending"])));
  await lockStocks(tx, { garageId: g, branchId: j.branchId }, toFit.map((l) => l.partId));
  const lines = toFit.filter((l) => l.availability === "reserved");
  for (const l of lines) {
    await issueReservedStock(tx, { garageId: g, branchId: j.branchId, partId: l.partId!, userId: ctx.user.id }, { quantity: l.quantity, workOrderLineId: l.id, firstBatch: l.batchId, allowExpired: l.expiredReason !== null }).catch((err: unknown) => {
      if (!(err instanceof ExpiredStockError)) throw err;
      throw new WorkOrderError(`${err.message} Someone with the Inventory settings right can allow it on the job card in the web app, or receive fresh stock.`);
    });
    await tx.update(workOrderLine).set({ availability: "issued", reservedQuantity: "0" }).where(eq(workOrderLine.id, l.id));
  }
  return lines.length;
}

export type ShortIssue = { lineId: string; partId: string; description: string; quantity: string; unit: string | null; issuedShort: string; onHandAfter: string };

/**
 * Force close: fit every pending part line anyway. The whole line quantity leaves the store
 * (ledger: used_in_service, noted as a force close) and stock may go negative; a later receipt
 * pays it back. The caller has locked the sheet and checked the right and the reason.
 */
export async function issuePendingPartsShort(tx: Tx, ctx: Actor, woId: string, reason: string): Promise<ShortIssue[]> {
  const g = ctx.garage.id;
  const [wo] = await tx.select({ jobId: workOrder.jobId, number: workOrder.number }).from(workOrder).where(and(eq(workOrder.id, woId), eq(workOrder.garageId, g)));
  if (!wo) throw new WorkOrderError("This job card no longer exists.");
  const j = await jobBranch(tx, g, wo.jobId);
  const lines = await tx
    .select()
    .from(workOrderLine)
    .where(and(eq(workOrderLine.workOrderId, woId), eq(workOrderLine.availability, "pending")))
    .orderBy(asc(workOrderLine.sortOrder));
  const out: ShortIssue[] = [];
  for (const l of lines) {
    if (!l.partId) throw new WorkOrderError(`${l.description} is pending but isn't a catalogue part.`);
    const r = await issueShortStock(
      tx,
      { garageId: g, branchId: j.branchId, partId: l.partId, userId: ctx.user.id },
      { quantity: l.quantity, reservedQuantity: l.reservedQuantity, workOrderLineId: l.id, note: `Force closed ${wo.number}: ${reason}`, firstBatch: l.batchId, allowExpired: l.expiredReason !== null },
    );
    await tx.update(workOrderLine).set({ availability: "issued", reservedQuantity: "0" }).where(eq(workOrderLine.id, l.id));
    out.push({ lineId: l.id, partId: l.partId, description: l.description, quantity: l.quantity, unit: l.unit, issuedShort: r.issuedShort, onHandAfter: r.onHand });
  }
  return out;
}

/**
 * Release every reservation on the job's open sheets and close them (RWR or cancel). Fitted
 * parts stay issued; returning them to stock is a separate "returned_from_service" adjustment.
 */
export async function releaseWorkOrderReservations(tx: Tx, ctx: Actor, jobId: string, to: "rwr" | "cancelled") {
  const g = ctx.garage.id;
  const sheets = await tx
    .select({ id: workOrder.id })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, jobId), notInArray(workOrder.status, CLOSED_WO_STATUSES)))
    .orderBy(asc(workOrder.id))
    .for("update");
  if (!sheets.length) return;
  const j = await jobBranch(tx, g, jobId);
  const sheetIds = sheets.map((s) => s.id);
  const allHeld = await tx
    .select({ id: workOrderLine.id, workOrderId: workOrderLine.workOrderId, partId: workOrderLine.partId, reservedQuantity: workOrderLine.reservedQuantity })
    .from(workOrderLine)
    .where(and(inArray(workOrderLine.workOrderId, sheetIds), inArray(workOrderLine.availability, ["reserved", "pending"])));
  // Other cards waiting on these parts get the freed stock (locked before the stock rows).
  const freeing = allHeld.filter((l) => l.partId && toMilli(l.reservedQuantity) > 0).map((l) => l.partId);
  const waiting = await lockSheetsWaitingFor(tx, g, j.branchId, freeing, sheetIds);
  for (const s of sheets) {
    const held = allHeld.filter((l) => l.workOrderId === s.id);
    for (const l of held) {
      if (l.partId && toMilli(l.reservedQuantity) > 0) {
        await releaseStock(tx, { garageId: g, branchId: j.branchId, partId: l.partId, userId: ctx.user.id }, l.reservedQuantity);
      }
      await tx.update(workOrderLine).set({ reservedQuantity: "0", availability: null }).where(eq(workOrderLine.id, l.id));
    }
    await tx.update(workOrder).set({ status: to, updatedAt: sql`now()` }).where(and(eq(workOrder.id, s.id), eq(workOrder.garageId, ctx.garage.id)));
    // A draft PO for this card is no longer needed; placed POs stay (the goods restock the shelf).
    await syncJobCardPo(tx, ctx, s.id);
  }
  if (freeing.length) await fillWaitingSheets(tx, ctx, waiting, `the visit's job card was ${to === "rwr" ? "closed as RWR" : "cancelled"}`);
}

/**
 * Open job cards of a branch with pending lines for any of these parts, oldest first, locked.
 * Called before stock comes in or a reservation is given back, so the lock order stays
 * sheet → stock_level (the same order every job card change uses). `exclude` skips sheets the
 * caller is closing or already holds.
 *
 * Then locks the stock of these parts, of every other part those cards wait for (fillWaitingSheets
 * tries them all again) and of `also`, the rest the caller will touch.
 */
export async function lockSheetsWaitingFor(
  tx: Tx,
  garageId: string,
  branchId: string,
  partIds: (string | null)[],
  exclude: string[] = [],
  also: (string | null)[] = [],
): Promise<{ id: string; number: string; jobId: string }[]> {
  const ids = [...new Set(partIds.filter((id): id is string => !!id))];
  const place = { garageId, branchId };
  if (ids.length === 0) {
    await lockStocks(tx, place, also);
    return [];
  }
  const waiting = await tx
    .selectDistinct({ id: workOrder.id, createdAt: workOrder.createdAt })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .innerJoin(workOrderLine, eq(workOrderLine.workOrderId, workOrder.id))
    .where(
      and(
        eq(workOrder.garageId, garageId),
        eq(job.branchId, branchId),
        inArray(workOrder.status, OPEN_WO_STATUSES),
        eq(workOrderLine.availability, "pending"),
        inArray(workOrderLine.partId, ids),
        exclude.length ? notInArray(workOrder.id, exclude) : undefined,
      ),
    );
  if (waiting.length === 0) {
    await lockStocks(tx, place, [...ids, ...also], true);
    return [];
  }
  // Lock in id order (deadlock-safe), hand back in age order (oldest sheet gets stock first).
  const locked = await tx
    .select({ id: workOrder.id, number: workOrder.number, jobId: workOrder.jobId, createdAt: workOrder.createdAt })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, garageId), inArray(workOrder.id, waiting.map((w) => w.id))))
    .orderBy(asc(workOrder.id))
    .for("update");
  await lockStocks(tx, place, [...ids, ...also, ...(await pendingParts(tx, locked.map((l) => l.id)))], true);
  return locked
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id))
    .map(({ id, number, jobId }) => ({ id, number, jobId }));
}

/** Every part on a job card, fitted or not. */
async function partsOn(tx: Tx, woId: string): Promise<(string | null)[]> {
  const rows = await tx.selectDistinct({ partId: workOrderLine.partId }).from(workOrderLine).where(eq(workOrderLine.workOrderId, woId));
  return rows.map((r) => r.partId);
}

/** Parts still pending on these job cards. */
async function pendingParts(tx: Tx, sheetIds: string[]): Promise<(string | null)[]> {
  if (sheetIds.length === 0) return [];
  const rows = await tx.selectDistinct({ partId: workOrderLine.partId }).from(workOrderLine).where(and(inArray(workOrderLine.workOrderId, sheetIds), eq(workOrderLine.availability, "pending")));
  return rows.map((r) => r.partId);
}

/** A part line on a job card that holds stock, newest card first: the first to give it up. */
export type HoldingLine = { id: string; workOrderId: string; partId: string; quantity: string; reservedQuantity: string };

/**
 * For a stock count: the job cards it can touch at a branch, locked in one statement in id order
 * (before any stock row, as everywhere else). `waiting`, oldest first, wait for parts the count
 * found more of; `holding` are lines that reserve parts it found fewer of, newest card first.
 */
export async function lockSheetsForCount(
  tx: Tx,
  garageId: string,
  branchId: string,
  parts: { more: string[]; fewer: string[] },
): Promise<{ waiting: { id: string; number: string; jobId: string }[]; sheets: Map<string, { number: string; jobId: string }>; holding: HoldingLine[] }> {
  const wants = parts.more.length ? and(eq(workOrderLine.availability, "pending"), inArray(workOrderLine.partId, parts.more), inArray(workOrder.status, OPEN_WO_STATUSES)) : undefined;
  const holds = parts.fewer.length ? and(sql`${workOrderLine.reservedQuantity} > 0`, inArray(workOrderLine.partId, parts.fewer)) : undefined;
  const place = { garageId, branchId };
  const counted = [...parts.more, ...parts.fewer];
  if (!wants && !holds) return { waiting: [], sheets: new Map(), holding: [] };
  const atBranch = and(eq(workOrder.garageId, garageId), eq(job.branchId, branchId));
  const touched = await tx
    .selectDistinct({ id: workOrder.id })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .innerJoin(workOrderLine, eq(workOrderLine.workOrderId, workOrder.id))
    .where(and(atBranch, or(wants, holds)));
  if (touched.length === 0) {
    await lockStocks(tx, place, counted);
    return { waiting: [], sheets: new Map(), holding: [] };
  }
  const locked = await tx
    .select({ id: workOrder.id, number: workOrder.number, jobId: workOrder.jobId, createdAt: workOrder.createdAt })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, garageId), inArray(workOrder.id, touched.map((t) => t.id))))
    .orderBy(asc(workOrder.id))
    .for("update");
  await lockStocks(tx, place, [...counted, ...(await pendingParts(tx, locked.map((l) => l.id)))]);
  // Read the lines only now: they can't change while their card is locked.
  const lines = await tx
    .select({
      id: workOrderLine.id,
      workOrderId: workOrderLine.workOrderId,
      partId: workOrderLine.partId,
      quantity: workOrderLine.quantity,
      reservedQuantity: workOrderLine.reservedQuantity,
      availability: workOrderLine.availability,
    })
    .from(workOrderLine)
    .where(and(inArray(workOrderLine.workOrderId, locked.map((l) => l.id)), inArray(workOrderLine.partId, [...parts.more, ...parts.fewer])));
  const byAge = [...locked].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id));
  const rank = new Map(byAge.map((s, i) => [s.id, i]));
  const more = new Set(parts.more);
  const fewer = new Set(parts.fewer);
  const waitingIds = new Set(lines.filter((l) => l.availability === "pending" && more.has(l.partId!)).map((l) => l.workOrderId));
  return {
    waiting: byAge.filter((s) => waitingIds.has(s.id)).map(({ id, number, jobId }) => ({ id, number, jobId })),
    sheets: new Map(locked.map((s) => [s.id, { number: s.number, jobId: s.jobId }])),
    holding: lines
      .filter((l) => fewer.has(l.partId!) && toMilli(l.reservedQuantity) > 0)
      .sort((a, b) => rank.get(b.workOrderId)! - rank.get(a.workOrderId)! || b.id.localeCompare(a.id))
      .map((l) => ({ id: l.id, workOrderId: l.workOrderId, partId: l.partId!, quantity: l.quantity, reservedQuantity: l.reservedQuantity })),
  };
}

/**
 * After stock comes in or is freed at a branch: retry pending lines on the given sheets (oldest
 * first, locked by lockSheetsWaitingFor) and note the result on each visit's timeline. `because`
 * finishes "reserved on JC-0001 after …". Returns how many lines became fully reserved.
 */
export async function fillWaitingSheets(tx: Tx, ctx: Actor, sheets: { id: string; number: string; jobId: string }[], because: string): Promise<number> {
  let total = 0;
  for (const s of sheets) {
    const filled = await retryPendingParts(tx, ctx, s.id);
    if (filled === 0) continue;
    total += filled;
    await addJobEvent(tx, ctx, s.jobId, "part_reserved", `${filled} pending ${filled === 1 ? "part" : "parts"} reserved on ${s.number} after ${because}`, {
      workOrderId: s.id,
      because,
      filled,
    });
  }
  return total;
}
