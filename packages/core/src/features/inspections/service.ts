import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { inspection, inspectionItem, part, staff } from "@bms-carvolf/database/schema";

import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { INSPECTION_SECTIONS, INSPECTION_TYPES } from "../../config/checklists";
import { jobStage as JOB_STAGE_TAGS } from "../../config/status";
import { addJobEvent, canMoveStage, CLOSED_STAGES, lockJob, setJobStage, type JobStage, type ServiceActor } from "../jobs/service";
import { createWorkOrder, findWorkOrderForJob } from "../job-sheets/service";
import { findCurrentEstimate } from "../estimates/service";
import { estimateLabel } from "../estimates/schemas";
import { planJobSheet, type PlanPart } from "./plan";
import type { InspectionItemValues, InspectionType, Priority } from "./schemas";

/*
 * Inspection core. Every function runs in the caller's transaction, locks the job first and
 * then the inspection (the same order as the other service screens), and writes job_event
 * and activity_log in that transaction.
 */

export type InspectionRow = typeof inspection.$inferSelect;

export class InspectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InspectionError";
  }
}

/** Stages from which completing an inspection moves the visit on. */
const PRE_SERVICE_STAGES: JobStage[] = ["checked_in", "inspection", "estimate"];

async function lockInspection(tx: Tx, garageId: string, id: string): Promise<InspectionRow> {
  const [row] = await tx
    .select()
    .from(inspection)
    .where(and(eq(inspection.id, id), eq(inspection.garageId, garageId)))
    .for("update");
  if (!row) throw new InspectionError("This inspection no longer exists.");
  return row;
}

async function assertStaff(tx: Tx, garageId: string, staffId: string | null | undefined) {
  if (!staffId) return null;
  const [s] = await tx
    .select({ id: staff.id })
    .from(staff)
    .where(and(eq(staff.id, staffId), eq(staff.garageId, garageId), isNull(staff.deletedAt)));
  if (!s) throw new InspectionError("Inspector not found.");
  return s.id;
}

/**
 * Send a checked-in visit to inspection: one inspection with the default checklist (one row
 * per component, no result yet), and the job moves to Inspection.
 */
export async function startInspection(
  tx: Tx,
  ctx: ServiceActor,
  jobId: string,
  input: { type: InspectionType; priority: Priority; inspectorStaffId?: string | null },
): Promise<{ id: string; number: string }> {
  const g = ctx.garage.id;
  const current = await lockJob(tx, ctx, jobId);
  if (!canMoveStage(current.stage, "inspection") || current.stage === "inspection") {
    throw new InspectionError(`${current.jobNumber} is ${JOB_STAGE_TAGS[current.stage].label.toLowerCase()}; it can't be sent to inspection.`);
  }
  const [draft] = await tx
    .select({ number: inspection.number })
    .from(inspection)
    .where(and(eq(inspection.garageId, g), eq(inspection.jobId, jobId), eq(inspection.status, "draft")))
    .limit(1);
  if (draft) throw new InspectionError(`${current.jobNumber} already has inspection ${draft.number} in progress.`);
  const inspectorStaffId = await assertStaff(tx, g, input.inspectorStaffId);

  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "inspection" });
  const [row] = await tx
    .insert(inspection)
    .values({ garageId: g, jobId, number, type: input.type, priority: input.priority, inspectorStaffId })
    .returning({ id: inspection.id });
  const id = row!.id;
  let order = 0;
  await tx.insert(inspectionItem).values(
    INSPECTION_SECTIONS.flatMap((s) => s.items.map((item) => ({ inspectionId: id, section: s.key, component: item.component, sortOrder: order++ }))),
  );
  await setJobStage(tx, ctx, current, "inspection", `Sent to ${INSPECTION_TYPES[input.type].toLowerCase()} inspection ${number}`);
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "inspection",
    entityId: id,
    summary: `Started ${INSPECTION_TYPES[input.type].toLowerCase()} inspection ${number} for ${current.jobNumber}`,
  });
  return { id, number };
}

/** Draft and open visit, or a message saying why the checklist can't change. */
function assertEditable(ins: InspectionRow, stage: JobStage, jobNumber: string) {
  if (ins.status === "completed") throw new InspectionError(`${ins.number} is completed and can't be changed.`);
  if (CLOSED_STAGES.includes(stage)) throw new InspectionError(`${jobNumber} is ${JOB_STAGE_TAGS[stage].label.toLowerCase()}; ${ins.number} can't be changed.`);
}

/** Parts picked on the checklist must be live parts of this garage. */
async function partsFor(tx: Tx, garageId: string, ids: string[]): Promise<Map<string, PlanPart>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await tx
    .select({ id: part.id, name: part.name, partNumber: part.partNumber, unit: part.unit, sellingPrice: part.sellingPrice, taxRate: part.taxRate })
    .from(part)
    .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), inArray(part.id, unique)));
  if (rows.length !== unique.length) throw new InspectionError("A part on the checklist is no longer in the catalogue. Pick it again.");
  return new Map(rows.map((r) => [r.id, r]));
}

/** Replace every row (fine while draft). Returns the new rows in checklist order. */
async function replaceItems(tx: Tx, garageId: string, inspectionId: string, items: InspectionItemValues[]) {
  // A part only makes sense on a Replace row; drop stale picks so they don't reach the job card.
  const clean = items.map((i) => ({ ...i, partId: i.action === "replace" ? i.partId : null }));
  const parts = await partsFor(
    tx,
    garageId,
    clean.map((i) => i.partId).filter((x): x is string => !!x),
  );
  await tx.delete(inspectionItem).where(eq(inspectionItem.inspectionId, inspectionId));
  const rows = await tx
    .insert(inspectionItem)
    .values(clean.map((i, sortOrder) => ({ inspectionId, ...i, sortOrder })))
    .returning();
  rows.sort((a, b) => a.sortOrder - b.sortOrder);
  await tx.update(inspection).set({ updatedAt: sql`now()` }).where(and(eq(inspection.id, inspectionId), eq(inspection.garageId, garageId)));
  return { rows, parts };
}

export async function saveInspectionDraft(tx: Tx, ctx: ServiceActor, id: string, items: InspectionItemValues[]) {
  const g = ctx.garage.id;
  const [head] = await tx.select({ jobId: inspection.jobId }).from(inspection).where(and(eq(inspection.id, id), eq(inspection.garageId, g)));
  if (!head) throw new InspectionError("This inspection no longer exists.");
  const job = await lockJob(tx, ctx, head.jobId);
  const ins = await lockInspection(tx, g, id);
  assertEditable(ins, job.stage, job.jobNumber);
  const { rows } = await replaceItems(tx, g, id, items);
  const checked = rows.filter((r) => r.result).length;
  await logActivity(tx, ctx, {
    action: "update",
    entityType: "inspection",
    entityId: id,
    summary: `Saved ${ins.number} as a draft (${checked} of ${rows.length} checked)`,
  });
  return { number: ins.number, checked, total: rows.length };
}

/**
 * Complete: save the rows, require a result on every row, open the job card from the
 * actioned rows (unless the visit already has one, e.g. a pre-delivery inspection), mark the
 * inspection completed and move the visit into service.
 *
 * While the visit's estimate waits for the customer (draft or sent), no job card opens and no
 * stock is held: the visit goes to Estimate, and approving the estimate opens the job card.
 */
export async function completeInspection(tx: Tx, ctx: ServiceActor, id: string, items: InspectionItemValues[]) {
  const g = ctx.garage.id;
  const [head] = await tx.select({ jobId: inspection.jobId }).from(inspection).where(and(eq(inspection.id, id), eq(inspection.garageId, g)));
  if (!head) throw new InspectionError("This inspection no longer exists.");
  const job = await lockJob(tx, ctx, head.jobId);
  const ins = await lockInspection(tx, g, id);
  assertEditable(ins, job.stage, job.jobNumber);

  const { rows, parts } = await replaceItems(tx, g, id, items);
  const missing = rows.filter((r) => !r.result).length;
  if (missing) throw new InspectionError(`${missing} ${missing === 1 ? "item has" : "items have"} no result. Mark each one OK, Attention or Issue.`);

  const existing = await findWorkOrderForJob(tx, g, job.id);
  let workOrder: { id: string; number: string; status: string; pending: number } | null = null;
  // Read without a row lock: approveEstimate locks the estimate, then the job we already hold.
  const quote = existing ? null : await findCurrentEstimate(tx, g, job.id);
  const awaiting = quote && (quote.status === "draft" || quote.status === "sent") ? { id: quote.id, label: estimateLabel(quote.number, quote.version) } : null;
  if (!existing && !awaiting) {
    const plan = planJobSheet(rows, parts);
    workOrder = await createWorkOrder(tx, ctx, {
      jobId: job.id,
      source: "inspection",
      sourceInspectionId: id,
      instructions: job.complaint,
      tasks: plan.tasks.map((t) => ({ title: t.title, action: t.action, sourceInspectionItemId: rows[t.itemIndex]!.id })),
      lines: plan.parts.map((p) => ({ kind: "part", partId: p.partId, description: p.name, quantity: p.quantity, unitPrice: p.unitPrice, taxRate: p.taxRate })),
    });
  }

  await tx
    .update(inspection)
    .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(inspection.id, id), eq(inspection.garageId, ctx.garage.id)));

  const counts = { ok: 0, attention: 0, issue: 0 };
  for (const r of rows) counts[r.result!]++;
  const resultText = `${counts.ok} OK, ${counts.attention} attention, ${counts.issue} issue`;
  if (PRE_SERVICE_STAGES.includes(job.stage)) {
    if (awaiting) await setJobStage(tx, ctx, job, "estimate", `${ins.number} completed; waiting for approval of estimate ${awaiting.label}`);
    else await setJobStage(tx, ctx, job, "in_service", workOrder ? `Job card ${workOrder.number} opened from ${ins.number}` : `Moved to service after ${ins.number}`);
  }
  await addJobEvent(tx, ctx, job.id, "inspection_completed", `Inspection ${ins.number} completed: ${resultText}`, {
    inspectionId: id,
    workOrderId: workOrder?.id ?? null,
    ...counts,
  });
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "inspection",
    entityId: id,
    summary: `Completed ${ins.number} for ${job.jobNumber} (${resultText})${workOrder ? `; opened ${workOrder.number}` : ""}${awaiting ? `; estimate ${awaiting.label} awaits approval` : ""}`,
  });
  return { number: ins.number, jobId: job.id, workOrder, existingWorkOrder: existing, awaitingEstimate: awaiting };
}

