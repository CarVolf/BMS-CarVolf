import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { branch, customer, estimate, estimateLine, garage, garageService, job, part } from "@bms-carvolf/database/schema";

import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { actingStaffId } from "../../lib/support";
import { withPanel } from "../../config/body-panels";
import { RWR_REASONS } from "../../config/checklists";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { addJobEvent, CLOSED_STAGES, lockJob, returnWithoutRepair, setJobStage, type JobRow, type ServiceActor } from "../jobs/service";
import { createWorkOrder, findWorkOrderForJob, lineKey, syncWorkOrderLines, type PricedLineDraft } from "../job-sheets/service";
import { getDocumentSettings } from "../settings/settings-store";
import { notify } from "../notifications/notify";
import {
  displayStatus,
  editCreatesVersion,
  estimateLabel,
  isInterState,
  priceEstimate,
  resolveDiscount,
  subtotalOf,
  type EstimateLineDraft,
  type EstimateStatus,
  type RejectReason,
} from "./schemas";

/*
 * Estimate business rules. Every function runs inside the caller's transaction, locks the rows
 * it changes (estimate first, then job), and writes job_event + activity_log in the same
 * transaction. Stock is never touched here: approval hands the lines to the job card core,
 * which reserves through src/server/inventory/stock.ts.
 */

export class EstimateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EstimateError";
  }
}

export type EstimateRow = typeof estimate.$inferSelect;

export type EstimateDraftInput = {
  lines: EstimateLineDraft[];
  discountMode: "amount" | "percent";
  discountValue: string;
  withGst: boolean;
  notes: string | null;
};

const MAX_VERSIONS = 99;

async function lockEstimate(tx: Tx, garageId: string, id: string): Promise<EstimateRow> {
  const [row] = await tx
    .select()
    .from(estimate)
    .where(and(eq(estimate.id, id), eq(estimate.garageId, garageId)))
    .for("update");
  if (!row) throw new EstimateError("This estimate no longer exists.");
  return row;
}

function assertCurrent(e: EstimateRow) {
  if (!e.isCurrent) throw new EstimateError(`${estimateLabel(e.number, e.version)} has been revised. Open the current version.`);
}

function assertJobOpen(j: JobRow) {
  if (CLOSED_STAGES.includes(j.stage)) throw new EstimateError(`${j.jobNumber} is closed; its estimate can't change.`);
}

/** The current estimate of a job, if any (one per job). */
export async function findCurrentEstimate(tx: Tx, garageId: string, jobId: string) {
  const [row] = await tx
    .select({ id: estimate.id, number: estimate.number, version: estimate.version, status: estimate.status })
    .from(estimate)
    .where(and(eq(estimate.garageId, garageId), eq(estimate.jobId, jobId), eq(estimate.isCurrent, true)))
    .limit(1);
  return row ?? null;
}

/** IGST when the customer's GSTIN is from another state than the branch (or garage) GSTIN. */
async function jobInterState(tx: Tx, garageId: string, j: JobRow): Promise<boolean> {
  const [row] = await tx
    .select({ customerGstin: customer.gstin, branchGstin: branch.gstin, garageGstin: garage.gstin })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(branch, eq(branch.id, job.branchId))
    .innerJoin(garage, eq(garage.id, job.garageId))
    .where(and(eq(job.id, j.id), eq(job.garageId, garageId)));
  return isInterState(row?.customerGstin, row?.branchGstin ?? row?.garageGstin);
}

/**
 * Check every part and catalogue service belongs to the garage (and, for branch-specific
 * services, to the job's branch); fill HSN/SAC, unit and part names from the catalogue.
 */
async function resolveLines(tx: Tx, garageId: string, branchId: string, lines: EstimateLineDraft[]) {
  if (lines.length === 0) throw new EstimateError("Add at least one service, part or charge.");
  const partIds = [...new Set(lines.map((l) => l.partId).filter((x): x is string => !!x))];
  const svcIds = [...new Set(lines.map((l) => l.garageServiceId).filter((x): x is string => !!x))];
  const parts = partIds.length
    ? await tx
        .select({ id: part.id, name: part.name, hsnCode: part.hsnCode, unit: part.unit })
        .from(part)
        .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), inArray(part.id, partIds)))
        // Held until the lines pointing at them are saved, in id order (see lockParts).
        .orderBy(asc(part.id))
        .for("key share")
    : [];
  const svcs = svcIds.length
    ? await tx
        .select({ id: garageService.id, sacCode: garageService.sacCode })
        .from(garageService)
        .where(and(eq(garageService.garageId, garageId), inArray(garageService.id, svcIds), or(isNull(garageService.branchId), eq(garageService.branchId, branchId))))
    : [];
  const pById = new Map(parts.map((p) => [p.id, p]));
  const sById = new Map(svcs.map((s) => [s.id, s]));
  return lines.map((l) => {
    if (!Number.isInteger(l.unitPrice) || l.unitPrice < 0) throw new EstimateError(`Price for ${l.description || "a line"} isn't valid.`);
    if (l.kind === "part") {
      if (!l.partId) {
        // An outside part, typed by name: billed, not taken from stock.
        if (!l.description.trim()) throw new EstimateError("Every part needs a name.");
        return { ...l, description: l.description.trim(), hsnSac: null, unit: "nos" };
      }
      const p = pById.get(l.partId);
      if (!p) throw new EstimateError(`${l.description || "A part"} isn't in the parts catalogue. Choose the part from inventory.`);
      return { ...l, description: l.description.trim() || p.name, hsnSac: p.hsnCode, unit: p.unit };
    }
    if (l.partId) throw new EstimateError(`${l.description}: only part lines can carry a part.`);
    const s = l.garageServiceId ? sById.get(l.garageServiceId) : undefined;
    if (l.garageServiceId && !s) throw new EstimateError(`${l.description} isn't in this branch's service catalogue.`);
    if (!l.description.trim()) throw new EstimateError("Every line needs a description.");
    return { ...l, description: l.description.trim(), hsnSac: s?.sacCode ?? null, unit: "nos" };
  });
}

/**
 * Lasting references for a Body Shop estimate's lines. The same work on the same panel keeps its
 * reference, then the same work on another panel (a correction: a fitted part must stay one line), and
 * the rest are new. Worked out here rather than sent by the form, so no client can point a line at
 * another line's approval.
 */
async function lineRefs(tx: Tx, previousId: string, lines: EstimateLineDraft[]): Promise<string[]> {
  const before = await tx.select().from(estimateLine).where(eq(estimateLine.estimateId, previousId)).orderBy(asc(estimateLine.sortOrder));
  const free = before.filter((l) => l.lineRef);
  const refs: (string | undefined)[] = lines.map(() => undefined);
  for (const samePanel of [true, false]) {
    lines.forEach((l, i) => {
      if (refs[i]) return;
      const at = free.findIndex((b) => lineKey(b) === lineKey(l) && (!samePanel || (b.panel ?? null) === (l.panel ?? null)));
      if (at >= 0) refs[i] = free.splice(at, 1)[0]!.lineRef!;
    });
  }
  return refs.map((r) => r ?? randomUUID());
}

/** Price, then (re)write the estimate's lines and totals. `previousId`: the version these lines follow on from. */
async function writeLines(tx: Tx, garageId: string, j: JobRow, estimateId: string, input: EstimateDraftInput, previousId = estimateId) {
  const resolved = await resolveLines(tx, garageId, j.branchId, input.lines);
  const discount = resolveDiscount(subtotalOf(resolved), input.discountMode, input.discountValue);
  const priced = priceEstimate(resolved, { discount, withGst: input.withGst, interState: await jobInterState(tx, garageId, j) });
  const body = j.productKey === "body_shop";
  const refs = body ? await lineRefs(tx, previousId, priced.lines) : [];
  await tx.delete(estimateLine).where(eq(estimateLine.estimateId, estimateId));
  await tx.insert(estimateLine).values(
    priced.lines.map((l, i) => ({
      estimateId,
      kind: l.kind,
      garageServiceId: l.garageServiceId,
      partId: l.partId,
      description: l.description,
      hsnSac: resolved[i]!.hsnSac,
      quantity: l.quantity,
      unit: resolved[i]!.unit,
      unitPrice: l.unitPrice,
      discount: l.discount,
      // Without GST every line is charged, and stored, at 0%.
      taxRate: l.chargedRate,
      taxableAmount: l.taxableAmount,
      taxAmount: l.taxAmount,
      total: l.total,
      minutes: l.minutes,
      ...(body ? { lineRef: refs[i], panel: l.panel ?? null, bodyAction: l.bodyAction ?? null } : {}),
      sortOrder: i,
    })),
  );
  const t = priced.totals;
  await tx
    .update(estimate)
    .set({ withGst: input.withGst, subtotal: t.subtotal, discount: t.discount, taxTotal: t.taxTotal, total: t.total, notes: input.notes, updatedAt: sql`now()` })
    .where(and(eq(estimate.id, estimateId), eq(estimate.garageId, garageId)));
  return t;
}

async function markSent(tx: Tx, ctx: ServiceActor, e: Pick<EstimateRow, "id" | "number" | "version" | "jobId">, total: number, j: Pick<JobRow, "jobNumber" | "branchId">) {
  const { estimateValidityDays } = await getDocumentSettings(ctx.garage.id, tx);
  const validUntil = new Date(Date.now() + estimateValidityDays * 864e5);
  await tx.update(estimate).set({ status: "sent", sentAt: sql`now()`, validUntil, updatedAt: sql`now()` }).where(eq(estimate.id, e.id));
  const label = estimateLabel(e.number, e.version);
  await addJobEvent(tx, ctx, e.jobId, "estimate_sent", `Estimate ${label} sent for approval`, { estimateId: e.id, total, validUntil: validUntil.toISOString() });
  await logActivity(tx, ctx, { action: "status_change", entityType: "estimate", entityId: e.id, summary: `Sent ${label} for approval, valid until ${formatDate(validUntil)}` });
  await notify(tx, ctx, {
    event: "estimate_sent",
    module: "estimates",
    branchId: j.branchId,
    title: `Estimate ${label} sent for approval`,
    body: `${j.jobNumber} · ${formatINR(total / 100)}`,
    entityType: "estimate",
    entityId: e.id,
  });
}

/**
 * First save of a job's estimate: allocates the next estimate number (CVG001_0001), writes the lines, and moves a job that is
 * still at check-in to the estimate stage. `send` = Save & Send.
 */
export async function createEstimate(tx: Tx, ctx: ServiceActor, jobId: string, input: EstimateDraftInput, send = false) {
  const g = ctx.garage.id;
  const j = await lockJob(tx, ctx, jobId);
  assertJobOpen(j);
  const existing = await findCurrentEstimate(tx, g, jobId);
  if (existing) throw new EstimateError(`${j.jobNumber} already has estimate ${existing.number}. Open it to make changes.`);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "estimate" });
  const [row] = await tx
    .insert(estimate)
    .values({ garageId: g, jobId, number, version: 1, isCurrent: true, status: "draft", withGst: input.withGst, notes: input.notes, preparedBy: actingStaffId(ctx) })
    .returning({ id: estimate.id });
  const id = row!.id;
  const totals = await writeLines(tx, g, j, id, input);
  if (j.stage === "checked_in") await setJobStage(tx, ctx, j, "estimate", `Estimate ${number} started`);
  await addJobEvent(tx, ctx, jobId, "estimate_created", `Estimate ${number} created`, { estimateId: id, total: totals.total });
  await logActivity(tx, ctx, { action: "create", entityType: "estimate", entityId: id, summary: `Created estimate ${number} for ${j.jobNumber}` });
  if (send) await markSent(tx, ctx, { id, number, version: 1, jobId }, totals.total, j);
  return { id, number, version: 1, revised: false };
}

/**
 * Save changes. A draft is edited in place; a sent, approved or rejected estimate is kept as it
 * was and the changes become a new draft version with the same number.
 */
export async function updateEstimate(tx: Tx, ctx: ServiceActor, estimateId: string, input: EstimateDraftInput, send = false) {
  const g = ctx.garage.id;
  const e = await lockEstimate(tx, g, estimateId);
  assertCurrent(e);
  const j = await lockJob(tx, ctx, e.jobId);
  assertJobOpen(j);

  if (!editCreatesVersion(e.status)) {
    const totals = await writeLines(tx, g, j, e.id, input);
    await logActivity(tx, ctx, { action: "update", entityType: "estimate", entityId: e.id, summary: `Updated draft ${estimateLabel(e.number, e.version)}` });
    if (send) await markSent(tx, ctx, e, totals.total, j);
    return { id: e.id, number: e.number, version: e.version, revised: false };
  }

  if (e.version >= MAX_VERSIONS) throw new EstimateError(`${e.number} has reached ${MAX_VERSIONS} versions. Start a new visit for further changes.`);
  const version = e.version + 1;
  // Flip the old version first: only one current estimate per job (estimate_job_current_uq).
  await tx.update(estimate).set({ isCurrent: false, updatedAt: sql`now()` }).where(eq(estimate.id, e.id));
  const [row] = await tx
    .insert(estimate)
    .values({ garageId: g, jobId: e.jobId, number: e.number, version, isCurrent: true, status: "draft", withGst: input.withGst, notes: input.notes, preparedBy: actingStaffId(ctx) })
    .returning({ id: estimate.id });
  const id = row!.id;
  const totals = await writeLines(tx, g, j, id, input, e.id);
  const label = estimateLabel(e.number, version);
  await addJobEvent(tx, ctx, e.jobId, "estimate_revised", `Estimate revised to ${label}`, { estimateId: id, previousId: e.id, total: totals.total });
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "estimate",
    entityId: id,
    summary: `Revised ${e.number} to version ${version} (was ${e.status === "sent" ? "awaiting approval" : e.status})`,
  });
  if (send) await markSent(tx, ctx, { id, number: e.number, version, jobId: e.jobId }, totals.total, j);
  return { id, number: e.number, version, revised: true };
}

/** Mark a draft as sent and start its validity period. R1 doesn't message the customer. */
export async function sendEstimate(tx: Tx, ctx: ServiceActor, estimateId: string) {
  const g = ctx.garage.id;
  const e = await lockEstimate(tx, g, estimateId);
  assertCurrent(e);
  if (e.status !== "draft") throw new EstimateError(`${estimateLabel(e.number, e.version)} has already been sent.`);
  const j = await lockJob(tx, ctx, e.jobId);
  assertJobOpen(j);
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(estimateLine).where(eq(estimateLine.estimateId, e.id));
  if (!n) throw new EstimateError("Add at least one service, part or charge before sending.");
  await markSent(tx, ctx, e, e.total, j);
  return { number: estimateLabel(e.number, e.version) };
}

async function assertDecidable(e: EstimateRow) {
  assertCurrent(e);
  if (e.status === "draft") throw new EstimateError(`Send ${estimateLabel(e.number, e.version)} before recording the customer's decision.`);
  if (e.status !== "sent") throw new EstimateError(`${estimateLabel(e.number, e.version)} is already ${e.status}.`);
}

/**
 * Customer approved: open the job card from the estimate (or bring the existing sheet in line
 * with it when this is a revision mid-job) and move the visit into service.
 */
export async function approveEstimate(tx: Tx, ctx: ServiceActor, estimateId: string) {
  const g = ctx.garage.id;
  const e = await lockEstimate(tx, g, estimateId);
  await assertDecidable(e);
  const label = estimateLabel(e.number, e.version);
  if (displayStatus(e, new Date()) === "expired") {
    throw new EstimateError(`${label} expired on ${formatDate(e.validUntil!)}. Revise it to confirm prices, then send it again.`);
  }
  let j = await lockJob(tx, ctx, e.jobId);
  assertJobOpen(j);

  const lines = await tx.select().from(estimateLine).where(eq(estimateLine.estimateId, e.id)).orderBy(asc(estimateLine.sortOrder));
  if (!lines.length) throw new EstimateError(`${label} has no lines to approve.`);
  const drafts: PricedLineDraft[] = lines.map((l) => ({
    kind: l.kind,
    garageServiceId: l.garageServiceId,
    partId: l.partId,
    description: l.description,
    hsnSac: l.hsnSac,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    discount: l.discount,
    taxRate: l.taxRate,
    lineRef: l.lineRef,
    panel: l.panel,
    bodyAction: l.bodyAction,
  }));

  await tx.update(estimate).set({ status: "approved", decidedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(estimate.id, e.id));

  const existing = await findWorkOrderForJob(tx, g, e.jobId);
  let workOrder: { id: string; number: string; created: boolean; pending: number };
  if (existing) {
    const r = await syncWorkOrderLines(tx, ctx, existing.id, drafts);
    workOrder = { id: existing.id, number: existing.number, created: false, pending: r.pending };
  } else {
    const r = await createWorkOrder(tx, ctx, {
      jobId: e.jobId,
      source: "estimate",
      sourceEstimateId: e.id,
      tasks: lines.filter((l) => l.kind === "service").map((l) => ({ title: withPanel(l.description, l.panel), estimatedMinutes: l.minutes })),
      lines: drafts,
    });
    workOrder = { id: r.id, number: r.number, created: true, pending: r.pending };
  }

  if (j.stage !== "in_service") j = await setJobStage(tx, ctx, j, "in_service", `Estimate ${label} approved`);
  await addJobEvent(
    tx,
    ctx,
    e.jobId,
    "estimate_approved",
    workOrder.created ? `Estimate ${label} approved; job card ${workOrder.number} opened` : `Estimate ${label} approved; job card ${workOrder.number} updated`,
    { estimateId: e.id, workOrderId: workOrder.id, total: e.total },
  );
  await logActivity(tx, ctx, {
    action: "approve",
    entityType: "estimate",
    entityId: e.id,
    summary: `Customer approved ${label} (${workOrder.created ? "opened" : "updated"} job card ${workOrder.number})`,
  });
  await notify(tx, ctx, {
    event: "estimate_decided",
    module: "estimates",
    branchId: j.branchId,
    title: `Estimate ${label} approved`,
    body: `Job card ${workOrder.number} ${workOrder.created ? "opened" : "updated"} · ${j.jobNumber}`,
    entityType: "estimate",
    entityId: e.id,
  });
  return { label, workOrder, jobStage: j.stage };
}

/**
 * Customer declined. Before any work starts the vehicle goes back unrepaired (RWR at the
 * estimate stage). If the job card already exists this was a revision mid-job: the rejection
 * is recorded and work continues on the sheet as it was.
 */
export async function rejectEstimate(tx: Tx, ctx: ServiceActor, estimateId: string, input: { reason: RejectReason; note?: string | null }) {
  const g = ctx.garage.id;
  const e = await lockEstimate(tx, g, estimateId);
  await assertDecidable(e);
  const note = input.note?.trim() || null;
  if (input.reason === "other" && !note) throw new EstimateError("Add a note for the reason.");
  const label = estimateLabel(e.number, e.version);
  const j = await lockJob(tx, ctx, e.jobId);
  assertJobOpen(j);

  await tx.update(estimate).set({ status: "rejected", rejectionReason: input.reason, decidedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(estimate.id, e.id));
  const reasonText = RWR_REASONS[input.reason].toLowerCase();
  await addJobEvent(tx, ctx, e.jobId, "estimate_rejected", `Estimate ${label} rejected: ${reasonText}${note ? ` (${note})` : ""}`, {
    estimateId: e.id,
    reason: input.reason,
    note,
  });
  await logActivity(tx, ctx, { action: "reject", entityType: "estimate", entityId: e.id, summary: `Customer rejected ${label}: ${reasonText}${note ? ` (${note})` : ""}` });
  await notify(tx, ctx, {
    event: "estimate_decided",
    module: "estimates",
    branchId: j.branchId,
    severity: "warning",
    title: `Estimate ${label} rejected`,
    body: `${RWR_REASONS[input.reason]}${note ? `: ${note}` : ""} · ${j.jobNumber}`,
    entityType: "estimate",
    entityId: e.id,
  });

  const sheet = await findWorkOrderForJob(tx, g, e.jobId);
  if (sheet) return { label, rwr: false, workOrderNumber: sheet.number };
  await returnWithoutRepair(tx, ctx, e.jobId, { reason: input.reason, note });
  return { label, rwr: true, workOrderNumber: null };
}

export type { EstimateStatus };
