import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { claimLine, estimate, estimateLine, insuranceClaim, insurer, invoice } from "@bms-carvolf/database/schema";
import type { DbOrTx, Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { allocateNumber } from "../../server/db/sequence";
import { todayIST } from "../invoices/billing";
import { addJobEvent } from "../jobs/events";
import { checkInVehicle, CLOSED_STAGES, lockJob, setJobStage, type CheckInInput, type JobRow, type ServiceActor } from "../jobs/service";
import { jobStage as JOB_STAGE_TAGS } from "../../config/status";
import { formatINR } from "@bms-carvolf/utils/format";
import { estimateLabel } from "../estimates/schemas";
import { canDecide, CLAIM_STATUSES, decisionStatus, isOpenClaim, type ClaimKind, type OpenClaimStep } from "./schemas";

/*
 * The insurance claim of a body shop job: who insures the car, what the insurer calls the claim, the
 * survey, and how far it has got. One per job. It needs no workflow step switched on: the survey is
 * part of the claim, not an inspection.
 *
 * Every function runs in the caller's transaction and locks the job, then the claim; a decision also
 * reads the estimate, which comes before both. Splitting the bill by what was approved isn't here yet
 * (docs/architecture/body-shop-plan.md, step 3.2b).
 */

export class ClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaimError";
  }
}

type ClaimRow = typeof insuranceClaim.$inferSelect;

export type ClaimDetails = {
  insurerId: string;
  tpaId?: string | null;
  kind: ClaimKind;
  policyNo: string;
  insurerClaimNo?: string | null;
  accidentOn: string;
  surveyorName?: string | null;
  surveyorPhone?: string | null;
  surveyOn?: string | null;
  surveyNotes?: string | null;
  /** Paise. */
  excess: number;
};

const text = (v: string | null | undefined) => v?.trim() || null;

/** Checks the details and gives the row to save. An insurer since made inactive may stay on a claim that has it. */
async function checked(tx: Tx, d: ClaimDetails, before: ClaimRow | null) {
  const pick = async (id: string, kind: "insurer" | "tpa", was: string | null | undefined) => {
    const [row] = await tx.select({ kind: insurer.kind, isActive: insurer.isActive }).from(insurer).where(eq(insurer.id, id));
    if (!row || row.kind !== kind || (!row.isActive && was !== id)) throw new ClaimError(kind === "tpa" ? "Choose the TPA from the list." : "Choose the insurer from the list.");
  };
  await pick(d.insurerId, "insurer", before?.insurerId);
  if (d.tpaId) await pick(d.tpaId, "tpa", before?.tpaId);
  const policyNo = text(d.policyNo);
  if (!policyNo) throw new ClaimError("Enter the policy number.");
  if (d.accidentOn > todayIST()) throw new ClaimError("The accident date can't be in the future.");
  if (d.surveyOn && d.surveyOn < d.accidentOn) throw new ClaimError("The survey can't be before the accident.");
  if (!Number.isInteger(d.excess) || d.excess < 0) throw new ClaimError("Enter the excess in rupees, or 0.");
  return {
    insurerId: d.insurerId,
    tpaId: d.tpaId ?? null,
    kind: d.kind,
    policyNo,
    insurerClaimNo: text(d.insurerClaimNo),
    accidentOn: d.accidentOn,
    surveyorName: text(d.surveyorName),
    surveyorPhone: text(d.surveyorPhone),
    surveyOn: d.surveyOn || null,
    surveyNotes: text(d.surveyNotes),
    excess: d.excess,
  };
}

function assertBodyJob(j: JobRow) {
  if (j.productKey !== "body_shop") throw new ClaimError(`${j.jobNumber} isn't a Body Shop job, so it can't have a claim.`);
  if (CLOSED_STAGES.includes(j.stage)) throw new ClaimError(`${j.jobNumber} is ${JOB_STAGE_TAGS[j.stage].label.toLowerCase()}, so its claim can't change.`);
}

async function insertClaim(tx: Tx, ctx: ServiceActor, j: Pick<JobRow, "id" | "jobNumber">, d: ClaimDetails) {
  const g = ctx.garage.id;
  const values = await checked(tx, d, null);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "claim" });
  const [row] = await tx.insert(insuranceClaim).values({ garageId: g, jobId: j.id, number, ...values, createdBy: ctx.user.id }).returning({ id: insuranceClaim.id });
  await addJobEvent(tx, ctx, j.id, "claim_opened", `Insurance claim ${number} opened`, { claimId: row!.id, kind: values.kind });
  await logActivity(tx, ctx, { action: "create", entityType: "insurance_claim", entityId: row!.id, summary: `Opened claim ${number} on ${j.jobNumber}`, after: values });
  return { id: row!.id, number };
}

export type NewClaimInput = { visit: Omit<CheckInInput, "productKey">; claim: ClaimDetails };

/**
 * New Claim: the car comes in as a Body Shop visit with its claim, and waits at the estimate stage. No
 * job card opens; work starts from the estimate.
 */
export async function startClaim(tx: Tx, ctx: ServiceActor, input: NewClaimInput): Promise<{ id: string; number: string; jobId: string; jobNumber: string }> {
  const visit = await checkInVehicle(tx, ctx, { ...input.visit, productKey: "body_shop" });
  const j = await lockJob(tx, ctx, visit.id);
  const claim = await insertClaim(tx, ctx, j, input.claim);
  await setJobStage(tx, ctx, j, "estimate", `Waiting for an estimate on ${claim.number}`);
  return { ...claim, jobId: j.id, jobNumber: j.jobNumber };
}

/** Add a claim to a body job that came in without one. Once a bill exists, who pays is already decided. */
export async function addClaim(tx: Tx, ctx: ServiceActor, jobId: string, d: ClaimDetails): Promise<{ id: string; number: string }> {
  const j = await lockJob(tx, ctx, jobId);
  assertBodyJob(j);
  const [has] = await tx.select({ number: insuranceClaim.number }).from(insuranceClaim).where(and(eq(insuranceClaim.jobId, jobId), eq(insuranceClaim.garageId, ctx.garage.id)));
  if (has) throw new ClaimError(`${j.jobNumber} already has claim ${has.number}.`);
  if (await billed(tx, ctx.garage.id, jobId)) throw new ClaimError(`${j.jobNumber} already has an invoice. Void it, or delete the draft, before adding a claim.`);
  return insertClaim(tx, ctx, j, d);
}

/** Any invoice of the job that isn't void, drafts included. */
export async function billed(tx: DbOrTx, garageId: string, jobId: string): Promise<boolean> {
  const [row] = await tx.select({ id: invoice.id }).from(invoice).where(and(eq(invoice.garageId, garageId), eq(invoice.jobId, jobId), ne(invoice.status, "void"))).limit(1);
  return !!row;
}

/** Locks the job, then its claim, and refuses a job that is closed or at a branch the person can't change. */
async function lockClaim(tx: Tx, ctx: ServiceActor, id: string): Promise<{ claim: ClaimRow; job: JobRow }> {
  const mine = and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, ctx.garage.id));
  const [ref] = await tx.select({ jobId: insuranceClaim.jobId }).from(insuranceClaim).where(mine);
  if (!ref) throw new ClaimError("This claim no longer exists.");
  const j = await lockJob(tx, ctx, ref.jobId);
  assertBodyJob(j);
  const [claim] = await tx.select().from(insuranceClaim).where(mine).for("update");
  if (!claim) throw new ClaimError("This claim no longer exists.");
  return { claim, job: j };
}

/**
 * Change some of a claim's details; what isn't given stays as it is now, so saving the survey can't
 * undo someone else's change to the policy. Who pays and the excess are fixed once the job is billed.
 */
export async function updateClaim(tx: Tx, ctx: ServiceActor, id: string, d: Partial<ClaimDetails>): Promise<{ number: string }> {
  const { claim, job: j } = await lockClaim(tx, ctx, id);
  const next = await checked(tx, { ...claim, ...d }, claim);
  const money = next.insurerId !== claim.insurerId || next.kind !== claim.kind || next.excess !== claim.excess;
  if (money && (await billed(tx, ctx.garage.id, j.id))) throw new ClaimError(`${j.jobNumber} already has an invoice, so the insurer, claim type and excess can't change. Void it, or delete the draft, first.`);
  if (next.insurerId !== claim.insurerId && !isOpenClaim(claim.status)) throw new ClaimError(`${claim.number} has been decided by its insurer, so the insurer can't change.`);
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== claim[k]);
  if (changed.length === 0) return { number: claim.number };
  await tx.update(insuranceClaim).set({ ...next, updatedAt: sql`now()` }).where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, ctx.garage.id)));
  if (changed.includes("surveyOn") && next.surveyOn) await addJobEvent(tx, ctx, j.id, "claim_survey", `Survey on ${claim.number}${next.surveyorName ? ` by ${next.surveyorName}` : ""}`, { claimId: id, surveyOn: next.surveyOn });
  await logActivity(tx, ctx, {
    action: "update",
    entityType: "insurance_claim",
    entityId: id,
    summary: `Updated claim ${claim.number}`,
    before: Object.fromEntries(changed.map((k) => [k, claim[k]])),
    after: Object.fromEntries(changed.map((k) => [k, next[k]])),
  });
  return { number: claim.number };
}

/** Move a claim the insurer hasn't decided to another step, forwards or back. */
export async function moveClaim(tx: Tx, ctx: ServiceActor, id: string, to: OpenClaimStep): Promise<{ number: string }> {
  const { claim, job: j } = await lockClaim(tx, ctx, id);
  if (!isOpenClaim(claim.status)) throw new ClaimError(`The insurer has already decided ${claim.number}.`);
  const label = CLAIM_STATUSES[to].label;
  if (claim.status === to) throw new ClaimError(`${claim.number} is already ${label}.`);
  if (to === "estimate_sent") {
    const [e] = await tx
      .select({ id: estimate.id })
      .from(estimate)
      .innerJoin(estimateLine, eq(estimateLine.estimateId, estimate.id))
      .where(and(eq(estimate.garageId, ctx.garage.id), eq(estimate.jobId, j.id), eq(estimate.isCurrent, true)))
      .limit(1);
    if (!e) throw new ClaimError(`Make the estimate for ${j.jobNumber} before marking it sent.`);
  }
  await tx.update(insuranceClaim).set({ status: to, updatedAt: sql`now()` }).where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, ctx.garage.id)));
  await addJobEvent(tx, ctx, j.id, "claim_status", `${claim.number}: ${label}`, { claimId: id, from: claim.status, to });
  await logActivity(tx, ctx, { action: "status_change", entityType: "insurance_claim", entityId: id, summary: `Marked claim ${claim.number} ${label}`, before: { status: claim.status }, after: { status: to } });
  return { number: claim.number };
}

export type DecisionInput = { estimateId: string; lines: { lineRef: string; approved: number; note?: string | null }[] };

/**
 * Record what the insurer approved, for every line of the current estimate; the claim's status follows
 * from the amounts. Recording again corrects it, until the job is billed. Locks the estimate, then the
 * job, then the claim: the order approving an estimate takes them in.
 */
export async function recordDecision(tx: Tx, ctx: ServiceActor, id: string, input: DecisionInput): Promise<{ number: string; status: "approved" | "partly_approved" | "rejected" }> {
  const g = ctx.garage.id;
  const [e] = await tx.select().from(estimate).where(and(eq(estimate.id, input.estimateId), eq(estimate.garageId, g))).for("update");
  const { claim, job: j } = await lockClaim(tx, ctx, id);
  if (!e || e.jobId !== j.id) throw new ClaimError(`That estimate isn't for ${j.jobNumber}.`);
  const label = estimateLabel(e.number, e.version);
  if (!e.isCurrent) throw new ClaimError(`${label} has been revised. Reload to see the current version.`);
  if (e.status === "draft") throw new ClaimError(`${label} is still a draft. Send it before recording the insurer's decision.`);
  if (e.status === "rejected") throw new ClaimError(`The customer rejected ${label}. Revise it first.`);
  if (!canDecide(claim.status)) throw new ClaimError(`Mark ${claim.number} Estimate Sent before recording the insurer's decision.`);
  if (await billed(tx, g, j.id)) throw new ClaimError(`${j.jobNumber} already has an invoice, so the insurer's decision can't change. Void it, or delete the draft, first.`);

  const lines = await tx.select().from(estimateLine).where(eq(estimateLine.estimateId, e.id)).orderBy(asc(estimateLine.sortOrder));
  const given = new Map(input.lines.map((l) => [l.lineRef, l]));
  if (lines.length === 0 || given.size !== lines.length || input.lines.length !== lines.length || lines.some((l) => !l.lineRef || !given.has(l.lineRef))) {
    throw new ClaimError(`Enter an amount for every line of ${label}. Reload if its lines have changed.`);
  }
  const rows = lines.map((l, i) => {
    const d = given.get(l.lineRef!)!;
    if (!Number.isInteger(d.approved) || d.approved < 0) throw new ClaimError(`Enter the amount approved for ${l.description}, or 0.`);
    if (d.approved > l.taxableAmount) throw new ClaimError(`${l.description} is ${formatINR(l.taxableAmount / 100)} before GST. The insurer can't approve more than that.`);
    return {
      garageId: g,
      claimId: id,
      lineRef: l.lineRef!,
      description: l.description,
      panel: l.panel,
      bodyAction: l.bodyAction,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxableAmount: l.taxableAmount,
      approved: d.approved,
      note: text(d.note),
      sortOrder: i,
    };
  });
  const status = decisionStatus(rows);
  const before = await tx.select({ lineRef: claimLine.lineRef, approved: claimLine.approved }).from(claimLine).where(and(eq(claimLine.claimId, id), eq(claimLine.garageId, g)));
  await tx.delete(claimLine).where(and(eq(claimLine.claimId, id), eq(claimLine.garageId, g)));
  await tx.insert(claimLine).values(rows);
  await tx.update(insuranceClaim).set({ status, decidedAt: sql`now()`, decidedBy: ctx.user.id, updatedAt: sql`now()` }).where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, g)));
  // No amounts here: people without claim rights read this timeline.
  const what = CLAIM_STATUSES[status].label;
  await addJobEvent(tx, ctx, j.id, "claim_decided", `${claim.number}: ${what} by the insurer on ${label}${before.length ? " (decision updated)" : ""}`, { claimId: id, estimateId: e.id, from: claim.status, to: status });
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "insurance_claim",
    entityId: id,
    summary: `Recorded the insurer's decision on ${claim.number}: ${what} (${label})`,
    before: { status: claim.status, lines: before },
    after: { status, lines: rows.map((r) => ({ lineRef: r.lineRef, approved: r.approved, of: r.taxableAmount })) },
  });
  return { number: claim.number, status };
}

/** The insurer wants another look after approving, while repairs run. Their next decision ends it. */
export async function reinspectClaim(tx: Tx, ctx: ServiceActor, id: string): Promise<{ number: string }> {
  const { claim, job: j } = await lockClaim(tx, ctx, id);
  if (claim.status !== "approved" && claim.status !== "partly_approved") throw new ClaimError(`Only an approved claim can go for re-inspection. ${claim.number} is ${CLAIM_STATUSES[claim.status].label}.`);
  await tx.update(insuranceClaim).set({ status: "re_inspection", updatedAt: sql`now()` }).where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, ctx.garage.id)));
  await addJobEvent(tx, ctx, j.id, "claim_status", `${claim.number}: ${CLAIM_STATUSES.re_inspection.label}`, { claimId: id, from: claim.status, to: "re_inspection" });
  await logActivity(tx, ctx, { action: "status_change", entityType: "insurance_claim", entityId: id, summary: `Marked claim ${claim.number} ${CLAIM_STATUSES.re_inspection.label}`, before: { status: claim.status }, after: { status: "re_inspection" } });
  return { number: claim.number };
}

/** Take a claim off its job, before the insurer decides: added by mistake, or the customer will pay instead. */
export async function removeClaim(tx: Tx, ctx: ServiceActor, id: string, reason: string): Promise<{ number: string; jobId: string }> {
  const why = reason.trim();
  if (!why) throw new ClaimError("Give a reason for removing the claim.");
  const { claim, job: j } = await lockClaim(tx, ctx, id);
  if (!isOpenClaim(claim.status)) throw new ClaimError(`The insurer has decided ${claim.number}, so it stays on record.`);
  if (await billed(tx, ctx.garage.id, j.id)) throw new ClaimError(`${j.jobNumber} already has an invoice, so its claim stays.`);
  await tx.delete(insuranceClaim).where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, ctx.garage.id)));
  await addJobEvent(tx, ctx, j.id, "claim_removed", `Claim ${claim.number} removed: ${why}`, { number: claim.number });
  await logActivity(tx, ctx, { action: "delete", entityType: "insurance_claim", entityId: id, summary: `Removed claim ${claim.number} from ${j.jobNumber}: ${why}`, before: claim });
  return { number: claim.number, jobId: j.id };
}
