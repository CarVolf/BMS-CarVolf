import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { branch, claimLine, customer, estimate, estimateLine, insuranceClaim, insurer, job, user, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { can } from "@bms-carvolf/authorization/access";
import { db } from "../../server/db";
import { lineOffAt } from "../../server/db/record-scope";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { registrationKey } from "../../lib/numbering";
import { isUuid } from "../../lib/validation";
import { getJobSummary, getJobTimeline } from "../jobs/queries";
import { CLOSED_STAGES } from "../jobs/service";
import { canDecide, decisionTotals, isOpenClaim, type ClaimKind, type ClaimStatus, type DecidedLine } from "./schemas";
import { billed } from "./service";

/* Insurance claim reads, limited to the branches the person works at. */

export const CLAIM_SORT = ["opened", "accident"] as const;

const branchIds = (ctx: GarageContext) => ctx.branches.map((b) => b.id);
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
const tpa = alias(insurer, "claim_tpa");
const decider = alias(user, "claim_decider");

async function claimDecision(garageId: string, claimId: string): Promise<DecidedLine[]> {
  return db.select().from(claimLine).where(and(eq(claimLine.claimId, claimId), eq(claimLine.garageId, garageId))).orderBy(asc(claimLine.sortOrder));
}

export type ClaimRow = {
  id: string;
  number: string;
  insurerClaimNo: string | null;
  jobNumber: string;
  customerName: string;
  registrationNo: string;
  vehicle: string;
  insurerName: string;
  tpaName: string | null;
  policyNo: string;
  kind: ClaimKind;
  status: ClaimStatus;
  accidentOn: string;
  surveyOn: string | null;
  /** Paise. */
  excess: number;
  branchName: string;
  openedAt: Date;
};

export async function listClaims(params: ListParams, f: { status?: ClaimStatus; insurer?: string; kind?: ClaimKind } = {}, scope?: GarageContext): Promise<{ rows: ClaimRow[]; total: number }> {
  const ctx = scope ?? (await requireModule("claims"));
  const q = params.q;
  const key = q ? registrationKey(q) : "";
  const digits = q ? q.replace(/\D/g, "") : "";
  const where = and(
    eq(insuranceClaim.garageId, ctx.garage.id),
    inArray(job.branchId, branchIds(ctx)),
    f.status ? eq(insuranceClaim.status, f.status) : undefined,
    f.kind ? eq(insuranceClaim.kind, f.kind) : undefined,
    f.insurer && isUuid(f.insurer) ? eq(insuranceClaim.insurerId, f.insurer) : undefined,
    q
      ? or(
          ilike(insuranceClaim.number, like(q)),
          ilike(insuranceClaim.insurerClaimNo, like(q)),
          ilike(insuranceClaim.policyNo, like(q)),
          ilike(job.jobNumber, like(q)),
          ilike(customer.name, like(q)),
          key ? ilike(vehicle.registrationKey, `%${key}%`) : undefined,
          digits.length >= 4 ? ilike(customer.phone, `%${digits}%`) : undefined,
        )
      : undefined,
  );
  const col = params.sort?.field === "accident" ? insuranceClaim.accidentOn : insuranceClaim.createdAt;
  const [rows, [t]] = await Promise.all([
    db
      .select({ claim: insuranceClaim, jobNumber: job.jobNumber, customerName: customer.name, registrationNo: vehicle.registrationNo, make: vehicle.make, model: vehicle.model, insurerName: insurer.name, tpaName: tpa.name, branchName: branch.name })
      .from(insuranceClaim)
      .innerJoin(job, eq(job.id, insuranceClaim.jobId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .innerJoin(branch, eq(branch.id, job.branchId))
      .innerJoin(insurer, eq(insurer.id, insuranceClaim.insurerId))
      .leftJoin(tpa, eq(tpa.id, insuranceClaim.tpaId))
      .where(where)
      .orderBy(params.sort?.dir === "asc" ? asc(col) : desc(col), desc(insuranceClaim.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db
      .select({ n: count() })
      .from(insuranceClaim)
      .innerJoin(job, eq(job.id, insuranceClaim.jobId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(where),
  ]);
  return {
    rows: rows.map(({ claim: c, make, model, ...r }) => ({
      ...r,
      id: c.id,
      number: c.number,
      insurerClaimNo: c.insurerClaimNo,
      vehicle: `${make} ${model}`,
      policyNo: c.policyNo,
      kind: c.kind,
      status: c.status,
      accidentOn: c.accidentOn,
      surveyOn: c.surveyOn,
      excess: c.excess,
      openedAt: c.createdAt,
    })),
    total: t!.n,
  };
}

/** Insurers named on this garage's claims, for the list filter. */
export async function claimInsurerOptions() {
  const ctx = await requireModule("claims");
  return db
    .selectDistinct({ value: insurer.id, label: insurer.name })
    .from(insuranceClaim)
    .innerJoin(insurer, eq(insurer.id, insuranceClaim.insurerId))
    .innerJoin(job, eq(job.id, insuranceClaim.jobId))
    .where(and(eq(insuranceClaim.garageId, ctx.garage.id), inArray(job.branchId, branchIds(ctx))))
    .orderBy(asc(insurer.name));
}

export type ClaimFormOptions = { insurers: { value: string; label: string }[]; tpas: { value: string; label: string }[] };

/** Active insurers and TPAs, plus the ones the claim already names even if CarVolf has since made them inactive. */
export async function claimFormOptions(current?: { insurerId: string; tpaId: string | null }): Promise<ClaimFormOptions> {
  const keep = [current?.insurerId, current?.tpaId].filter((v): v is string => !!v);
  const rows = await db
    .select({ value: insurer.id, label: insurer.name, kind: insurer.kind })
    .from(insurer)
    .where(or(eq(insurer.isActive, true), keep.length ? inArray(insurer.id, keep) : undefined))
    .orderBy(asc(insurer.name));
  const of = (kind: string) => rows.filter((r) => r.kind === kind).map(({ value, label }) => ({ value, label }));
  return { insurers: of("insurer"), tpas: of("tpa") };
}

/** What New Claim can fill in once a vehicle is picked, and the open body job a claim could go on instead. */
export type ClaimStart = { policyNo: string; insurerId: string; addTo: { jobId: string; jobNumber: string } | null };

export async function claimStart(ctx: GarageContext, vehicleId: string): Promise<ClaimStart> {
  const [[v], insurers, open] = await Promise.all([
    db
      .select({ policyNo: vehicle.insurancePolicyNo, provider: vehicle.insuranceProvider })
      .from(vehicle)
      .where(liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, vehicleId))),
    db.select({ id: insurer.id, name: insurer.name }).from(insurer).where(and(eq(insurer.kind, "insurer"), eq(insurer.isActive, true))),
    db
      .select({ jobId: job.id, jobNumber: job.jobNumber })
      .from(job)
      .leftJoin(insuranceClaim, eq(insuranceClaim.jobId, job.id))
      .where(
        and(
          eq(job.garageId, ctx.garage.id),
          eq(job.vehicleId, vehicleId),
          eq(job.productKey, "body_shop"),
          inArray(job.branchId, branchIds(ctx)),
          notInArray(job.stage, CLOSED_STAGES),
          sql`${insuranceClaim.id} is null`,
        ),
      )
      .orderBy(desc(job.checkedInAt))
      .limit(1),
  ]);
  // The vehicle holds the insurer as typed text ("ICICI Lombard"): use it only when it points at one insurer.
  const typed = v?.provider?.trim().toLowerCase() ?? "";
  const matches = typed.length >= 3 ? insurers.filter((i) => i.name.toLowerCase().startsWith(typed)) : [];
  const exact = matches.find((i) => i.name.toLowerCase() === typed);
  return { policyNo: v?.policyNo ?? "", insurerId: (exact ?? (matches.length === 1 ? matches[0] : undefined))?.id ?? "", addTo: open[0] ?? null };
}

/** `problem`: why the job can't get a claim, in words; null when it can. */
export type ClaimableJob = { job: NonNullable<Awaited<ReturnType<typeof getJobSummary>>>; claimId: string | null; problem: string | null };

/** The job a claim is being added to (/claims/new?job=). Null when it isn't one of the person's jobs. */
export async function claimableJob(ctx: GarageContext, jobId: string): Promise<ClaimableJob | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await db
    .select({ productKey: job.productKey, branchId: job.branchId, stage: job.stage, claimId: insuranceClaim.id })
    .from(job)
    .leftJoin(insuranceClaim, eq(insuranceClaim.jobId, job.id))
    .where(and(eq(job.id, jobId), eq(job.garageId, ctx.garage.id), inArray(job.branchId, branchIds(ctx))));
  if (!row) return null;
  const [summary, hasInvoice] = await Promise.all([getJobSummary(ctx.garage.id, jobId), billed(db, ctx.garage.id, jobId)]);
  if (!summary) return null;
  const problem =
    row.productKey !== "body_shop"
      ? "It isn't a Body Shop job."
      : lineOffAt(ctx, row.branchId, row.productKey)
        ? "Its branch doesn't do Body Shop work any more."
        : CLOSED_STAGES.includes(row.stage)
          ? "The job is closed."
          : hasInvoice
            ? "It already has an invoice. Void it, or delete the draft, first."
            : null;
  return { job: summary, claimId: row.claimId, problem };
}

/** The claim of a job, for the job card and the estimate. Null when there is nothing to show the person. */
export async function jobClaim(ctx: GarageContext, jobId: string): Promise<{ claim: { id: string; number: string; status: ClaimStatus; kind: ClaimKind; excess: number; insurerName: string; decidedLines: DecidedLine[] } | null; canAdd: boolean } | null> {
  if (!can(ctx.access, "claims")) return null;
  const [row] = await db
    .select({ id: insuranceClaim.id, number: insuranceClaim.number, status: insuranceClaim.status, kind: insuranceClaim.kind, excess: insuranceClaim.excess, insurerName: insurer.name })
    .from(insuranceClaim)
    .innerJoin(insurer, eq(insurer.id, insuranceClaim.insurerId))
    .innerJoin(job, eq(job.id, insuranceClaim.jobId))
    .where(and(eq(insuranceClaim.jobId, jobId), eq(insuranceClaim.garageId, ctx.garage.id), inArray(job.branchId, branchIds(ctx))));
  if (row) return { claim: { ...row, decidedLines: isOpenClaim(row.status) ? [] : await claimDecision(ctx.garage.id, row.id) }, canAdd: false };
  if (!can(ctx.access, "claims", "create")) return null;
  const target = await claimableJob(ctx, jobId);
  return target && !target.problem ? { claim: null, canAdd: true } : null;
}

export type ClaimDetail = NonNullable<Awaited<ReturnType<typeof getClaim>>>;

export async function getClaim(id: string) {
  const ctx = await requireModule("claims");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ claim: insuranceClaim, insurerName: insurer.name, tpaName: tpa.name, branch: { id: branch.id, name: branch.name }, productKey: job.productKey, openedBy: user.name, decidedByName: decider.name })
    .from(insuranceClaim)
    .innerJoin(job, eq(job.id, insuranceClaim.jobId))
    .innerJoin(branch, eq(branch.id, job.branchId))
    .innerJoin(insurer, eq(insurer.id, insuranceClaim.insurerId))
    .leftJoin(tpa, eq(tpa.id, insuranceClaim.tpaId))
    .leftJoin(user, eq(user.id, insuranceClaim.createdBy))
    .leftJoin(decider, eq(decider.id, insuranceClaim.decidedBy))
    .where(and(eq(insuranceClaim.id, id), eq(insuranceClaim.garageId, g), inArray(job.branchId, branchIds(ctx))));
  if (!row) return null;
  const jobId = row.claim.jobId;
  const [summary, timeline, isBilled, [currentEstimate], [sheet], decidedLines] = await Promise.all([
    getJobSummary(g, jobId),
    getJobTimeline(g, jobId),
    billed(db, g, jobId),
    db
      .select({
        id: estimate.id,
        number: estimate.number,
        version: estimate.version,
        status: estimate.status,
      })
      .from(estimate)
      .where(and(eq(estimate.garageId, g), eq(estimate.jobId, jobId), eq(estimate.isCurrent, true)))
      .limit(1),
    db
      .select({ id: workOrder.id, number: workOrder.number })
      .from(workOrder)
      .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, jobId), notInArray(workOrder.status, ["cancelled"])))
      .orderBy(desc(workOrder.createdAt))
      .limit(1),
    claimDecision(g, id),
  ]);
  if (!summary) return null;
  const lines = currentEstimate ? await db.select().from(estimateLine).where(eq(estimateLine.estimateId, currentEstimate.id)).orderBy(asc(estimateLine.sortOrder)) : [];
  const closed = CLOSED_STAGES.includes(summary.stage);
  /** Why nothing on the claim can change now; null when it can. */
  const locked = closed
    ? `${summary.jobNumber} is closed, so its claim can't change.`
    : lineOffAt(ctx, row.branch.id, row.productKey)
      ? "This branch doesn't do Body Shop work any more, so its claims can't change."
      : null;
  // What stops the insurer's decision from being recorded now, in words.
  const waitsFor = locked
    ? locked
    : isBilled
      ? "The job has an invoice, so the decision can't change."
      : !canDecide(row.claim.status)
        ? "Record it once the claim is marked Estimate Sent."
        : !currentEstimate || currentEstimate.status === "draft"
          ? "Send the estimate first: a draft can still change."
          : currentEstimate.status === "rejected"
            ? "The customer rejected the estimate. Revise it first."
            : null;
  return {
    claim: row.claim,
    canDecide: waitsFor === null && lines.length > 0 && lines.every((l) => l.lineRef),
    waitsFor,
    insurerName: row.insurerName,
    tpaName: row.tpaName,
    branch: row.branch,
    openedBy: row.openedBy,
    job: summary,
    timeline,
    estimate: currentEstimate ? { ...currentEstimate, hasLines: lines.length > 0 } : null,
    lines,
    /** What the insurer approved, as they saw each line. */
    decidedLines,
    decidedByName: row.decidedByName,
    totals: decisionTotals(lines, decidedLines),
    jobCard: sheet ?? null,
    billed: isBilled,
    /** The insurer has decided at least once. */
    decided: !isOpenClaim(row.claim.status),
    locked,
  };
}
