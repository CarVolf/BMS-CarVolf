import "server-only";
import { insurerHold } from "../claims/hold";
import { and, eq, isNull, sql } from "drizzle-orm";
import { qcCheck, qcCheckItem, staff, workOrder, workOrderTask } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { QC_SECTIONS } from "../../config/checklists";
import { workOrderStatus as WO_TAGS } from "../../config/status";
import { addJobEvent, lockJob, setJobStage, type ServiceActor } from "../jobs/service";
import { lockWorkOrder, WorkOrderError } from "../job-sheets/service";
import { createDraftInvoiceFromWorkOrder } from "../invoices/service";
import { notify } from "../notifications/notify";

/*
 * Quality control. One submission = one qc_check attempt with its items, in one transaction:
 *   pass → job card completed and locked, visit Ready for Delivery, draft invoice created;
 *   fail → job card back in progress with a rework task per failed item, visit In Service.
 */

export class QcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QcError";
  }
}

export type QcItemInput = { section: string; item: string; passed: boolean; remarks?: string | null };
export type QcSubmission = { workOrderId: string; inspectorStaffId: string | null; items: QcItemInput[]; notes?: string | null };

/** Score 0–100: share of items passed, rounded. */
export function qcScore(items: { passed: boolean }[]): number {
  if (items.length === 0) return 0;
  return Math.round((items.filter((i) => i.passed).length / items.length) * 100);
}

/** Every checklist item answered exactly once, in checklist order. */
function normalise(items: QcItemInput[]) {
  const byKey = new Map<string, QcItemInput>();
  for (const i of items) {
    const key = `${i.section}::${i.item}`;
    if (byKey.has(key)) throw new QcError(`${i.item} is answered twice.`);
    byKey.set(key, i);
  }
  const out: (QcItemInput & { sortOrder: number })[] = [];
  let order = 0;
  for (const s of QC_SECTIONS) {
    for (const item of s.items) {
      const answer = byKey.get(`${s.key}::${item}`);
      if (!answer || typeof answer.passed !== "boolean") throw new QcError(`Mark ${item} as pass or fail.`);
      byKey.delete(`${s.key}::${item}`);
      out.push({ section: s.key, item, passed: answer.passed, remarks: answer.remarks?.trim() || null, sortOrder: order++ });
    }
  }
  if (byKey.size) throw new QcError("The checklist has items that aren't on the QC checklist. Reload the page.");
  return out;
}

export async function submitQcCheck(tx: Tx, ctx: ServiceActor, input: QcSubmission) {
  const g = ctx.garage.id;
  const items = normalise(input.items);
  const [ref] = await tx.select({ jobId: workOrder.jobId }).from(workOrder).where(and(eq(workOrder.id, input.workOrderId), eq(workOrder.garageId, g)));
  if (!ref) throw new WorkOrderError("This job card no longer exists.");
  const jobRow = await lockJob(tx, ctx, ref.jobId);
  const wo = await lockWorkOrder(tx, ctx, input.workOrderId);
  if (wo.status !== "awaiting_qc") throw new QcError(`${wo.number} is ${WO_TAGS[wo.status].label.toLowerCase()}; only job cards awaiting QC can be checked.`);
  if (input.inspectorStaffId) {
    const [s] = await tx
      .select({ id: staff.id })
      .from(staff)
      .where(and(eq(staff.id, input.inspectorStaffId), eq(staff.garageId, g), eq(staff.status, "active"), isNull(staff.deletedAt)));
    if (!s) throw new QcError("Inspector not found.");
  }

  const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(${qcCheck.attempt}), 0)::int` }).from(qcCheck).where(and(eq(qcCheck.workOrderId, wo.id), eq(qcCheck.garageId, ctx.garage.id)));
  const attempt = Number(last) + 1;
  const failed = items.filter((i) => !i.passed);
  const result = failed.length === 0 ? ("pass" as const) : ("fail" as const);
  const score = qcScore(items);
  const [check] = await tx
    .insert(qcCheck)
    .values({ garageId: g, workOrderId: wo.id, attempt, result, score, inspectorStaffId: input.inspectorStaffId, notes: input.notes?.trim() || null, checkedAt: sql`now()` })
    .returning({ id: qcCheck.id });
  await tx.insert(qcCheckItem).values(items.map((i) => ({ qcCheckId: check!.id, section: i.section, item: i.item, passed: i.passed, remarks: i.remarks, sortOrder: i.sortOrder })));

  let invoiceId: string | null = null;
  if (result === "pass") {
    const hold = await insurerHold(tx, g, jobRow.id);
    if (hold) throw new WorkOrderError(hold);
    await tx.update(workOrder).set({ status: "completed", completedAt: sql`now()`, isLocked: true, updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
    await setJobStage(tx, ctx, jobRow, "ready_for_delivery", `QC passed on ${wo.number}`);
    await addJobEvent(tx, ctx, jobRow.id, "qc_passed", `QC passed (attempt ${attempt}, score ${score})`, { workOrderId: wo.id, qcCheckId: check!.id, attempt, score });
    invoiceId = (await createDraftInvoiceFromWorkOrder(tx, ctx, wo.id)).id;
  } else {
    const [{ maxT }] = await tx
      .select({ maxT: sql<number>`coalesce(max(${workOrderTask.sortOrder}), -1)::int` })
      .from(workOrderTask)
      .where(eq(workOrderTask.workOrderId, wo.id));
    await tx.insert(workOrderTask).values(
      failed.map((f, i) => ({ workOrderId: wo.id, title: `Rework · ${f.item}`, action: f.remarks, sortOrder: Number(maxT) + 1 + i })),
    );
    await tx.update(workOrder).set({ status: "in_progress", isLocked: false, updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
    await setJobStage(tx, ctx, jobRow, "in_service", `QC failed on ${wo.number}; back to service`);
    await addJobEvent(tx, ctx, jobRow.id, "qc_failed", `QC failed (attempt ${attempt}): ${failed.map((f) => f.item).join(", ")}`, {
      workOrderId: wo.id,
      qcCheckId: check!.id,
      attempt,
      score,
      items: failed.map((f) => ({ section: f.section, item: f.item, remarks: f.remarks })),
    });
  }
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "work_order",
    entityId: wo.id,
    summary: result === "pass" ? `QC passed on ${wo.number} (attempt ${attempt}, score ${score})` : `QC failed on ${wo.number} (attempt ${attempt}, ${failed.length} ${failed.length === 1 ? "item" : "items"})`,
    before: { status: wo.status },
    after: { status: result === "pass" ? "completed" : "in_progress", qcCheckId: check!.id },
  });
  if (result === "pass") {
    await notify(tx, ctx, {
      event: "vehicle_ready",
      module: "delivery",
      branchId: jobRow.branchId,
      title: `${jobRow.jobNumber} ready for delivery`,
      body: `QC passed on ${wo.number} (score ${score})`,
      entityType: "job",
      entityId: jobRow.id,
    });
  }
  return { number: wo.number, result, attempt, score, failed: failed.length, invoiceId };
}
