import "server-only";
import { CAR_SIZE_LABELS, type CarSize } from "../services/car-size";
import type { PhotoPhase } from "./photos";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { bay, invoice, job, staff, workOrder, workOrderInspectionPoint, workOrderLine, workOrderRecommendation, workOrderTask, vehicle } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { can, type Access } from "@bms-carvolf/authorization/access";
import { formatQty, fromMilli, toMilli } from "../../lib/quantity";
import { workOrderStatus as WO_TAGS } from "../../config/status";
import { addJobEvent, canMoveStage, lockJob, returnWithoutRepair, setJobStage, type JobRow, type RwrReason, type ServiceActor } from "../jobs/service";
import { PurchaseOrderError } from "../inventory/purchase-orders/service";
import { syncJobCardPo } from "./job-card-po";
import { createDraftInvoiceFromWorkOrder } from "../invoices/service";
import { notify } from "../notifications/notify";
import {
  addWorkOrderLines,
  issuePendingPartsShort,
  issueReservedParts,
  lockWorkOrder,
  OPEN_WO_STATUSES,
  refreshWorkOrder,
  removeWorkOrderLine,
  WorkOrderError,
  type PricedLineDraft,
  type WorkOrderRow,
} from "./service";

/*
 * Job card workflow on top of the core in ./service.ts: start, task progress, pause/resume,
 * parts shortages → PO, work complete, reopen, assignment, notes and recommendations.
 * Every function runs in the caller's transaction, locks the job then the sheet (the order
 * RWR uses), and writes job_event and activity_log in the same transaction.
 */

export type TaskStatus = (typeof workOrderTask.status.enumValues)[number];
type Priority = (typeof workOrderRecommendation.priority.enumValues)[number];


const label = (s: WorkOrderRow["status"]) => WO_TAGS[s].label.toLowerCase();

/** Lock the visit and its sheet (job first, like returnWithoutRepair, so the two never deadlock). */
async function lockSheet(tx: Tx, ctx: ServiceActor, woId: string): Promise<{ wo: WorkOrderRow; job: JobRow }> {
  const g = ctx.garage.id;
  const [ref] = await tx.select({ jobId: workOrder.jobId }).from(workOrder).where(and(eq(workOrder.id, woId), eq(workOrder.garageId, g)));
  if (!ref) throw new WorkOrderError("This job card no longer exists.");
  const jobRow = await lockJob(tx, ctx, ref.jobId);
  const wo = await lockWorkOrder(tx, ctx, woId);
  return { wo, job: jobRow };
}

function assertOpen(wo: WorkOrderRow) {
  if (wo.isLocked) throw new WorkOrderError(`${wo.number} is completed and locked. Reopen it to make changes.`);
  if (!OPEN_WO_STATUSES.includes(wo.status)) throw new WorkOrderError(`${wo.number} is ${label(wo.status)}; it can't be changed now.`);
}

/** Move the visit into service if it isn't there yet (sheet started from an inspection or estimate stage). */
async function ensureInService(tx: Tx, ctx: ServiceActor, jobRow: JobRow): Promise<JobRow> {
  if (jobRow.stage === "in_service") return jobRow;
  if (!canMoveStage(jobRow.stage, "in_service")) return jobRow;
  return setJobStage(tx, ctx, jobRow, "in_service", "Work started");
}

/** received → in_progress with startedAt; then awaiting_parts if anything is short. */
async function begin(tx: Tx, ctx: ServiceActor, wo: WorkOrderRow, jobRow: JobRow) {
  await tx
    .update(workOrder)
    .set({ status: "in_progress", startedAt: wo.startedAt ?? sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  await refreshWorkOrder(tx, ctx.garage.id, wo.id);
  await ensureInService(tx, ctx, jobRow);
  await addJobEvent(tx, ctx, jobRow.id, "work_started", `Work started on ${wo.number}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "status_change", entityType: "work_order", entityId: wo.id, summary: `Started work on ${wo.number}`, before: { status: wo.status }, after: { status: "in_progress" } });
}

export async function startWorkOrder(tx: Tx, ctx: ServiceActor, woId: string) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  if (wo.status !== "received") throw new WorkOrderError(`${wo.number} is already ${label(wo.status)}.`);
  await begin(tx, ctx, wo, jobRow);
  return { number: wo.number };
}

/** Task progress. The first task marked in progress or done starts the sheet. */
export async function setTaskStatus(tx: Tx, ctx: ServiceActor, woId: string, taskId: string, status: TaskStatus) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  if (wo.status === "paused") throw new WorkOrderError(`${wo.number} is paused. Resume it to tick off the requested service.`);
  const [task] = await tx.select().from(workOrderTask).where(and(eq(workOrderTask.id, taskId), eq(workOrderTask.workOrderId, wo.id)));
  if (!task) throw new WorkOrderError("That item is no longer on the job card.");
  if (task.status === status) return { title: task.title, status };
  await tx
    .update(workOrderTask)
    .set({ status, completedAt: status === "done" ? sql`now()` : null })
    .where(eq(workOrderTask.id, task.id));
  if (wo.status === "received" && (status === "done" || status === "in_progress")) await begin(tx, ctx, wo, jobRow);
  else await tx.update(workOrder).set({ updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  if (status === "done" || status === "skipped") {
    await addJobEvent(tx, ctx, jobRow.id, status === "done" ? "task_done" : "task_skipped", `${status === "done" ? "Done" : "Skipped"}: ${task.title}`, { workOrderId: wo.id, taskId: task.id });
  }
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `${task.title} on ${wo.number}: ${status.replace("_", " ")}` });
  return { title: task.title, status };
}

export async function pauseWorkOrder(tx: Tx, ctx: ServiceActor, woId: string, reason?: string | null) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  if (wo.status !== "in_progress" && wo.status !== "awaiting_parts") throw new WorkOrderError(`${wo.number} is ${label(wo.status)}; only work in progress can be paused.`);
  await tx.update(workOrder).set({ status: "paused", updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  const note = reason?.trim();
  await addJobEvent(tx, ctx, jobRow.id, "work_paused", note ? `Paused ${wo.number}: ${note}` : `Paused ${wo.number}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "status_change", entityType: "work_order", entityId: wo.id, summary: `Paused ${wo.number}`, before: { status: wo.status }, after: { status: "paused" } });
  return { number: wo.number };
}

export async function resumeWorkOrder(tx: Tx, ctx: ServiceActor, woId: string) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  if (wo.status !== "paused") throw new WorkOrderError(`${wo.number} isn't paused.`);
  await tx
    .update(workOrder)
    .set({ status: wo.startedAt ? "in_progress" : "received", updatedAt: sql`now()` })
    .where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  const r = await refreshWorkOrder(tx, ctx.garage.id, wo.id);
  await addJobEvent(tx, ctx, jobRow.id, "work_resumed", `Resumed ${wo.number}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "status_change", entityType: "work_order", entityId: wo.id, summary: `Resumed ${wo.number}`, before: { status: "paused" }, after: { status: r.status } });
  return { number: wo.number, status: r.status };
}

/**
 * Create PO on the job card: raise (or bring up to date) the card's draft PO for every stocked part
 * not yet on a PO. Used when the automatic PO was skipped (e.g. a job card made before POs were
 * raised without a default supplier).
 */
export async function raisePurchaseOrderForShortages(tx: Tx, ctx: ServiceActor, woId: string) {
  const { wo } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  try {
    const r = await syncJobCardPo(tx, ctx, wo.id, { manual: true });
    if (!r || r.action === "cancelled") throw new WorkOrderError(`${wo.number} has no parts to order.`);
    return { id: r.id, number: r.number };
  } catch (e) {
    if (e instanceof PurchaseOrderError) throw new WorkOrderError(e.message);
    throw e;
  }
}

/**
 * Finish a sheet without a QC check (the garage has QC switched off): completed and locked,
 * visit Ready for Delivery, draft invoice created, the same outcome as a QC pass. The job
 * event records qcSkipped so reports can tell the two apart.
 */
async function finishWithoutQc(tx: Tx, ctx: ServiceActor, wo: WorkOrderRow, jobRow: JobRow, issued: number) {
  await tx
    .update(workOrder)
    .set({ status: "completed", completedAt: sql`now()`, isLocked: true, updatedAt: sql`now()` })
    .where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  await setJobStage(tx, ctx, jobRow, "ready_for_delivery", `${wo.number} completed without QC`);
  await addJobEvent(tx, ctx, jobRow.id, "work_completed", `${wo.number} completed without QC${issued ? ` (${issued} ${issued === 1 ? "part" : "parts"} fitted)` : ""}`, {
    workOrderId: wo.id,
    issued,
    qcSkipped: true,
  });
  const inv = await createDraftInvoiceFromWorkOrder(tx, ctx, wo.id);
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "work_order",
    entityId: wo.id,
    summary: `Completed ${wo.number} without QC`,
    before: { status: wo.status },
    after: { status: "completed", qcSkipped: true, issued },
  });
  await notify(tx, ctx, {
    event: "vehicle_ready",
    module: "delivery",
    branchId: jobRow.branchId,
    title: `${jobRow.jobNumber} ready for delivery`,
    body: `${wo.number} completed`,
    entityType: "job",
    entityId: jobRow.id,
  });
  return inv.id;
}

/**
 * Work complete: every part fitted or reserved (none pending) and every task done or skipped.
 * Reserved parts are issued (ledger: used_in_service). With QC on, the sheet waits for QC and
 * the visit moves to Quality Check; with QC off it is completed and invoiced straight away.
 * `qc` comes from the garage's modules in the caller's session, never from the client.
 */
export async function completeWork(tx: Tx, ctx: ServiceActor, woId: string, opts: { qc: boolean } = { qc: true }) {
  return complete(tx, ctx, woId, opts, null);
}

/**
 * Force close: Work Complete while parts are still pending (Job Cards settings right, reason
 * required). Pending parts are issued anyway and stock may go negative; everything else
 * (tasks, pause, QC) follows Work Complete. Recorded on the visit timeline and activity log.
 */
export async function forceCompleteWork(tx: Tx, ctx: ServiceActor & { access: Access }, woId: string, opts: { qc: boolean; reason: string }) {
  if (!can(ctx.access, "job_sheets", "settings")) throw new WorkOrderError("Force closing a job card needs the Job Cards settings right.");
  const reason = opts.reason.trim();
  if (!reason) throw new WorkOrderError("Give a reason for force closing.");
  return complete(tx, ctx, woId, { qc: opts.qc }, reason);
}

async function complete(tx: Tx, ctx: ServiceActor, woId: string, opts: { qc: boolean }, forceReason: string | null) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  if (wo.status === "paused") throw new WorkOrderError(`${wo.number} is paused. Resume it first.`);
  if (wo.status === "received") throw new WorkOrderError(`Work on ${wo.number} hasn't started.`);
  const pendingParts = await tx
    .select({ description: workOrderLine.description })
    .from(workOrderLine)
    .where(and(eq(workOrderLine.workOrderId, wo.id), eq(workOrderLine.availability, "pending")));
  if (forceReason !== null && !pendingParts.length) throw new WorkOrderError(`${wo.number} has no pending parts. Use Work Complete.`);
  if (pendingParts.length && forceReason === null) {
    throw new WorkOrderError(`Waiting for ${pendingParts.length === 1 ? "a part" : `${pendingParts.length} parts`}: ${pendingParts.map((p) => p.description).join(", ")}.`);
  }
  const openTasks = await tx
    .select({ title: workOrderTask.title })
    .from(workOrderTask)
    .where(and(eq(workOrderTask.workOrderId, wo.id), inArray(workOrderTask.status, ["pending", "in_progress"])))
    .orderBy(asc(workOrderTask.sortOrder));
  if (openTasks.length) {
    throw new WorkOrderError(
      `${openTasks.length} requested service ${openTasks.length === 1 ? "item is" : "items are"} not done: ${openTasks.slice(0, 3).map((t) => t.title).join(", ")}${openTasks.length > 3 ? "…" : ""}. Mark them done or skipped.`,
    );
  }
  const issuedReserved = await issueReservedParts(tx, ctx, wo.id);
  const short = forceReason !== null ? await issuePendingPartsShort(tx, ctx, wo.id, forceReason) : [];
  const issued = issuedReserved + short.length;
  const belowZero = short.filter((p) => toMilli(p.onHandAfter) < 0).length;
  if (short.length) {
    const list = short.map((p) => `${p.description} × ${formatQty(p.quantity, p.unit)}`).join(", ");
    const negative = [...new Set(short.filter((p) => toMilli(p.onHandAfter) < 0).map((p) => p.partId))];
    await addJobEvent(tx, ctx, jobRow.id, "force_closed", `Force closed ${wo.number} with parts pending: ${list}. Reason: ${forceReason}`, {
      workOrderId: wo.id,
      reason: forceReason,
      parts: short,
    });
    await logActivity(tx, ctx, {
      action: "status_change",
      entityType: "work_order",
      entityId: wo.id,
      summary: `Force closed ${wo.number} with ${short.length} pending ${short.length === 1 ? "part" : "parts"}: ${forceReason}`,
      before: { status: wo.status, pendingParts: short.length },
      after: { forced: true, reason: forceReason, parts: short, negativeStockParts: negative },
    });
  }
  if (!opts.qc) {
    const invoiceId = await finishWithoutQc(tx, ctx, wo, await ensureInService(tx, ctx, jobRow), issued);
    return { number: wo.number, issued, belowZero, completed: true as const, invoiceId };
  }
  await tx.update(workOrder).set({ status: "awaiting_qc", updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  const inService = await ensureInService(tx, ctx, jobRow);
  await setJobStage(tx, ctx, inService, "quality_check", `Work complete on ${wo.number}; waiting for QC`);
  await addJobEvent(tx, ctx, jobRow.id, "work_completed", `Work complete on ${wo.number}${issued ? ` (${issued} ${issued === 1 ? "part" : "parts"} fitted)` : ""}`, { workOrderId: wo.id, issued });
  await logActivity(tx, ctx, { action: "status_change", entityType: "work_order", entityId: wo.id, summary: `Marked ${wo.number} work complete`, before: { status: wo.status }, after: { status: "awaiting_qc", issued } });
  await notify(tx, ctx, {
    event: "sent_to_qc",
    module: "qc",
    branchId: jobRow.branchId,
    title: `${wo.number} ready for QC`,
    body: `${jobRow.jobNumber} · work complete`,
    entityType: "work_order",
    entityId: wo.id,
  });
  return { number: wo.number, issued, belowZero, completed: false as const, invoiceId: null };
}

/**
 * A sheet left waiting for QC after the garage switched QC off: complete it the same way
 * Work Complete does without QC. Refused while QC is on (the QC check decides then).
 */
export async function completeAwaitingQc(tx: Tx, ctx: ServiceActor, woId: string, opts: { qc: boolean }) {
  if (opts.qc) throw new WorkOrderError("Quality Control is on for this garage. Complete the QC check instead.");
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  if (wo.status !== "awaiting_qc") throw new WorkOrderError(`${wo.number} is ${label(wo.status)}; only sheets waiting for QC can be completed here.`);
  const invoiceId = await finishWithoutQc(tx, ctx, wo, jobRow, 0);
  return { number: wo.number, invoiceId };
}

/** Unlock a completed sheet (settings right on Job Cards). Blocked once the invoice is issued. */
export async function reopenWorkOrder(tx: Tx, ctx: ServiceActor & { access: Access }, woId: string, reason: string) {
  if (!can(ctx.access, "job_sheets", "settings")) throw new WorkOrderError("Reopening a completed job card needs the Job Cards settings right.");
  const why = reason.trim();
  if (!why) throw new WorkOrderError("Give a reason for reopening.");
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  if (wo.status !== "completed") throw new WorkOrderError(`${wo.number} is ${label(wo.status)}; only completed job cards can be reopened.`);
  const [issued] = await tx
    .select({ number: invoice.number })
    .from(invoice)
    .where(and(eq(invoice.garageId, ctx.garage.id), eq(invoice.jobId, jobRow.id), eq(invoice.status, "issued")))
    .limit(1);
  if (issued) throw new WorkOrderError(`Invoice${issued.number ? ` ${issued.number}` : ""} has been issued for this visit. Void it before reopening.`);
  await tx
    .update(workOrder)
    .set({ status: "in_progress", isLocked: false, completedAt: null, reopenCount: wo.reopenCount + 1, updatedAt: sql`now()` })
    .where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  await setJobStage(tx, ctx, jobRow, "in_service", `Reopened ${wo.number}: ${why}`);
  await addJobEvent(tx, ctx, jobRow.id, "work_reopened", `Reopened ${wo.number}: ${why}`, { workOrderId: wo.id, reopenCount: wo.reopenCount + 1 });
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "work_order",
    entityId: wo.id,
    summary: `Reopened ${wo.number}: ${why}`,
    before: { status: wo.status, isLocked: true },
    after: { status: "in_progress", isLocked: false },
  });
  return { number: wo.number };
}

/** RWR from the job card: releases reservations, closes the sheet and the visit. */
export async function returnSheetWithoutRepair(tx: Tx, ctx: ServiceActor, woId: string, input: { reason: RwrReason; note?: string | null }) {
  const g = ctx.garage.id;
  const [ref] = await tx.select({ jobId: workOrder.jobId, number: workOrder.number }).from(workOrder).where(and(eq(workOrder.id, woId), eq(workOrder.garageId, g)));
  if (!ref) throw new WorkOrderError("This job card no longer exists.");
  await returnWithoutRepair(tx, ctx, ref.jobId, input);
  return { number: ref.number };
}

export type AssignInput = { engineerStaffId: string | null; bayId: string | null; expectedDeliveryAt: Date | null };

export async function assignWorkOrder(tx: Tx, ctx: ServiceActor, woId: string, input: AssignInput) {
  const g = ctx.garage.id;
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  if (["delivered", "rwr", "cancelled"].includes(wo.status)) throw new WorkOrderError(`${wo.number} is closed.`);
  let engineerName: string | null = null;
  let bayName: string | null = null;
  if (input.engineerStaffId) {
    const [s] = await tx
      .select({ name: staff.name })
      .from(staff)
      .where(and(eq(staff.id, input.engineerStaffId), eq(staff.garageId, g), eq(staff.status, "active"), isNull(staff.deletedAt)));
    if (!s) throw new WorkOrderError("Engineer not found.");
    engineerName = s.name;
  }
  if (input.bayId) {
    const [b] = await tx
      .select({ name: bay.name })
      .from(bay)
      .where(and(eq(bay.id, input.bayId), eq(bay.garageId, g), eq(bay.branchId, jobRow.branchId), eq(bay.isActive, true)));
    if (!b) throw new WorkOrderError("Bay not found at this branch.");
    bayName = b.name;
  }
  await tx
    .update(workOrder)
    .set({ engineerStaffId: input.engineerStaffId, bayId: input.bayId, expectedDeliveryAt: input.expectedDeliveryAt, updatedAt: sql`now()` })
    .where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  const changes: string[] = [];
  if (input.engineerStaffId !== wo.engineerStaffId) changes.push(engineerName ? `engineer ${engineerName}` : "no engineer");
  if (input.bayId !== wo.bayId) changes.push(bayName ? `bay ${bayName}` : "no bay");
  if ((input.expectedDeliveryAt?.getTime() ?? null) !== (wo.expectedDeliveryAt ? new Date(wo.expectedDeliveryAt).getTime() : null)) changes.push("expected delivery");
  if (changes.length) {
    await addJobEvent(tx, ctx, jobRow.id, "assigned", `${wo.number}: ${changes.join(", ")}`, { workOrderId: wo.id, ...input });
    await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `Updated ${wo.number}: ${changes.join(", ")}` });
  }
  return { number: wo.number };
}

export async function updateInstructions(tx: Tx, ctx: ServiceActor, woId: string, instructions: string | null) {
  const { wo } = await lockSheet(tx, ctx, woId);
  if (wo.isLocked || ["delivered", "rwr", "cancelled"].includes(wo.status)) throw new WorkOrderError(`${wo.number} is locked.`);
  await tx.update(workOrder).set({ instructions: instructions?.trim() || null, updatedAt: sql`now()` }).where(and(eq(workOrder.id, wo.id), eq(workOrder.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `Updated instructions on ${wo.number}` });
  return { number: wo.number };
}

/** Add one priced line (service, part or labour). Services and labour also get a task. */
export async function addSheetLine(tx: Tx, ctx: ServiceActor, woId: string, line: PricedLineDraft) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  // A service is work to do, so it adds a task; labour and parts are charges.
  const withTask = line.kind === "service";
  const r = await addWorkOrderLines(tx, ctx, wo.id, { lines: [line], tasks: withTask ? [{ title: line.description.trim() }] : [] });
  const [added] = await tx
    .select({ availability: workOrderLine.availability, reserved: workOrderLine.reservedQuantity, quantity: workOrderLine.quantity })
    .from(workOrderLine)
    .where(eq(workOrderLine.workOrderId, wo.id))
    .orderBy(sql`${workOrderLine.sortOrder} desc`)
    .limit(1);
  const short = added?.availability === "pending";
  const warranty = line.kind === "part" && line.underWarranty ? " under warranty" : "";
  await addJobEvent(
    tx,
    ctx,
    jobRow.id,
    short ? "part_pending" : "line_added",
    short ? `Added ${line.description} × ${line.quantity}${warranty}; ${fromMilli(toMilli(added!.quantity) - toMilli(added!.reserved))} short, pending` : `Added ${line.description} × ${line.quantity}${warranty}`,
    { workOrderId: wo.id, kind: line.kind },
  );
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `Added ${line.description} to ${wo.number}${warranty}` });
  return { number: wo.number, status: r.status, pending: short };
}

/**
 * Add a Requested Service item after the job card is made: a new row to tick off, also added to
 * the visit's Work Requested so the printed job card lists it.
 */
export async function addRequestedService(tx: Tx, ctx: ServiceActor, woId: string, text: string) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertOpen(wo);
  const title = text.trim().replace(/\s+/g, " ");
  if (title.length < 2) throw new WorkOrderError("Describe the requested service.");
  const existing = await tx.select({ title: workOrderTask.title }).from(workOrderTask).where(eq(workOrderTask.workOrderId, wo.id));
  if (existing.some((t) => t.title.trim().toLowerCase() === title.toLowerCase())) throw new WorkOrderError(`${title} is already in Requested Service.`);
  await addWorkOrderLines(tx, ctx, wo.id, { lines: [], tasks: [{ title }] });
  const complaint = [jobRow.complaint?.trim(), title].filter(Boolean).join("\n");
  await tx.update(job).set({ complaint, updatedAt: sql`now()` }).where(and(eq(job.id, jobRow.id), eq(job.garageId, ctx.garage.id)));
  await addJobEvent(tx, ctx, jobRow.id, "request_added", `Requested service added: ${title}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `Added requested service "${title}" to ${wo.number}` });
  return { number: wo.number, title };
}

export async function removeSheetLine(tx: Tx, ctx: ServiceActor, woId: string, lineId: string) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  const [line] = await tx.select({ description: workOrderLine.description }).from(workOrderLine).where(and(eq(workOrderLine.id, lineId), eq(workOrderLine.workOrderId, wo.id)));
  if (!line) throw new WorkOrderError("That line is no longer on the job card.");
  assertOpen(wo);
  await removeWorkOrderLine(tx, ctx, wo.id, lineId);
  await addJobEvent(tx, ctx, jobRow.id, "line_removed", `Removed ${line.description}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "update", entityType: "work_order", entityId: wo.id, summary: `Removed ${line.description} from ${wo.number}` });
  return { number: wo.number, description: line.description };
}

export type RecommendationInput = { text: string; priority: Priority; dueKm: number | null; dueDate: Date | null };

export async function addRecommendation(tx: Tx, ctx: ServiceActor, woId: string, input: RecommendationInput) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  if (["rwr", "cancelled"].includes(wo.status)) throw new WorkOrderError(`${wo.number} is closed.`);
  const text = input.text.trim();
  if (!text) throw new WorkOrderError("Describe the recommended work.");
  const [row] = await tx
    .insert(workOrderRecommendation)
    .values({ garageId: ctx.garage.id, workOrderId: wo.id, vehicleId: jobRow.vehicleId, text, priority: input.priority, dueKm: input.dueKm, dueDate: input.dueDate, createdBy: ctx.user.id })
    .returning({ id: workOrderRecommendation.id });
  await addJobEvent(tx, ctx, jobRow.id, "recommendation_added", `Recommended: ${text}`, { workOrderId: wo.id });
  await logActivity(tx, ctx, { action: "create", entityType: "work_order_recommendation", entityId: row!.id, summary: `Recommended "${text}" on ${wo.number}` });
  return { id: row!.id };
}

export async function deleteRecommendation(tx: Tx, ctx: ServiceActor, woId: string, recommendationId: string) {
  const { wo } = await lockSheet(tx, ctx, woId);
  const [rec] = await tx
    .select({ id: workOrderRecommendation.id, text: workOrderRecommendation.text, resolvedJobId: workOrderRecommendation.resolvedJobId })
    .from(workOrderRecommendation)
    .where(and(eq(workOrderRecommendation.id, recommendationId), eq(workOrderRecommendation.workOrderId, wo.id), eq(workOrderRecommendation.garageId, ctx.garage.id)));
  if (!rec) throw new WorkOrderError("That recommendation no longer exists.");
  if (rec.resolvedJobId) throw new WorkOrderError("That recommendation was done on a later visit and stays on record.");
  await tx.delete(workOrderRecommendation).where(and(eq(workOrderRecommendation.id, rec.id), eq(workOrderRecommendation.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "delete", entityType: "work_order_recommendation", entityId: rec.id, summary: `Removed recommendation "${rec.text}" from ${wo.number}` });
}

// ---------- Inspection points (added from a phone through the job card's QR) ----------

export type InspectionResult = (typeof workOrderInspectionPoint.result.enumValues)[number];
export type InspectionPointInput = { title: string; result: InspectionResult; note: string | null; photoUrl: string | null; /** Set for a before or after photo. */ phase?: PhotoPhase };

/** Points can be recorded until the job card is locked or the visit is closed. */
function assertInspectable(wo: WorkOrderRow) {
  if (["delivered", "rwr", "cancelled"].includes(wo.status)) throw new WorkOrderError(`${wo.number} is closed.`);
  if (wo.isLocked) throw new WorkOrderError(`${wo.number} is completed and locked. Reopen it to change its inspection or photos.`);
}

export async function addInspectionPoint(tx: Tx, ctx: ServiceActor, woId: string, input: InspectionPointInput) {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertInspectable(wo);
  const title = input.title.trim();
  if (!title) throw new WorkOrderError("Name the part or area checked.");
  const [row] = await tx
    .insert(workOrderInspectionPoint)
    .values({ garageId: ctx.garage.id, workOrderId: wo.id, title, result: input.result, note: input.note?.trim() || null, photoUrl: input.photoUrl, phase: input.phase ?? null, createdBy: ctx.user.id })
    .returning({ id: workOrderInspectionPoint.id });
  await addJobEvent(tx, ctx, jobRow.id, input.phase ? "photo_added" : "inspection_point_added", input.phase ? `Photo added · ${title}` : `Inspection: ${title}`, { workOrderId: wo.id, result: input.result });
  await logActivity(tx, ctx, { action: "create", entityType: "work_order_inspection_point", entityId: row!.id, summary: `${input.phase ? "Photo" : "Inspection point"} "${title}" on ${wo.number}` });
  return { id: row!.id, number: wo.number };
}

/** Removes the point and returns its photo URL so the caller can delete the file after commit. */
export async function deleteInspectionPoint(tx: Tx, ctx: ServiceActor, woId: string, pointId: string): Promise<{ title: string; photoUrl: string | null }> {
  const { wo } = await lockSheet(tx, ctx, woId);
  assertInspectable(wo);
  const [point] = await tx
    .select({ id: workOrderInspectionPoint.id, title: workOrderInspectionPoint.title, photoUrl: workOrderInspectionPoint.photoUrl })
    .from(workOrderInspectionPoint)
    .where(and(eq(workOrderInspectionPoint.id, pointId), eq(workOrderInspectionPoint.workOrderId, wo.id), eq(workOrderInspectionPoint.garageId, ctx.garage.id)));
  if (!point) throw new WorkOrderError("That inspection point no longer exists.");
  await tx.delete(workOrderInspectionPoint).where(and(eq(workOrderInspectionPoint.id, point.id), eq(workOrderInspectionPoint.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "delete", entityType: "work_order_inspection_point", entityId: point.id, summary: `Removed inspection point "${point.title}" from ${wo.number}` });
  return { title: point.title, photoUrl: point.photoUrl };
}

// ---------- Car size (services priced by size) ----------

/** Save the visiting car's size on its vehicle record, from an open job card. */
export async function setVehicleCarSize(tx: Tx, ctx: ServiceActor, woId: string, size: CarSize): Promise<{ registrationNo: string }> {
  const { wo, job: jobRow } = await lockSheet(tx, ctx, woId);
  assertInspectable(wo);
  const mine = liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, jobRow.vehicleId));
  const [car] = await tx.select({ id: vehicle.id, registrationNo: vehicle.registrationNo, size: vehicle.carSize }).from(vehicle).where(mine).for("update");
  if (!car) throw new WorkOrderError("This vehicle is no longer in your garage.");
  if (car.size === size) return car;
  await tx.update(vehicle).set({ carSize: size, updatedAt: sql`now()` }).where(mine);
  await logActivity(tx, ctx, { action: "update", entityType: "vehicle", entityId: car.id, summary: `Set the car size of ${car.registrationNo} to ${CAR_SIZE_LABELS[size]}`, before: { carSize: car.size }, after: { carSize: size } });
  return car;
}
