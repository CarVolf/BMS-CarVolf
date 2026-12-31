import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { customer, delivery, job, rwrCase, staff, vehicle, branch } from "@bms-carvolf/database/schema";
import { allocateNumber } from "../../server/db/sequence";
import type { DbOrTx, Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import { jobStage as JOB_STAGE_TAGS } from "../../config/status";
import { RWR_REASONS } from "../../config/checklists";
import { releaseWorkOrderReservations } from "../job-sheets/service";
import { notify } from "../notifications/notify";
import { addJobEvent } from "./events";
import { newJobProduct } from "./lines";
import { readProducts } from "../../server/auth/products";
import type { JobProductKey } from "@bms-carvolf/config/products";
import { inBranches, scopeOf, type RecordScope } from "../../server/db/record-scope";

/*
 * The visit. One job = one Job ID (CVG001_0142) from arrival to exit. Every function runs in
 * the caller's transaction, locks the job row it changes, and writes job_event (the visit
 * timeline) and activity_log in the same transaction.
 */

export type ServiceActor = Pick<GarageContext, "user" | "garage" | "staff">;
export type JobStage = (typeof job.stage.enumValues)[number];
export type JobRow = typeof job.$inferSelect;
export type RwrReason = (typeof rwrCase.reason.enumValues)[number];
export type RwrStage = (typeof rwrCase.stage.enumValues)[number];

export class JobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobError";
  }
}

export const CLOSED_STAGES: JobStage[] = ["delivered", "rwr", "cancelled"];

/**
 * Allowed stage moves (docs/architecture/data-model.md §4). RWR and cancel are allowed from
 * any open stage before the vehicle leaves; QC failure moves quality_check back to in_service.
 */
const NEXT: Record<JobStage, JobStage[]> = {
  checked_in: ["inspection", "estimate", "in_service"],
  inspection: ["estimate", "in_service"],
  estimate: ["in_service", "inspection"],
  // Straight to ready_for_delivery when the garage has QC switched off.
  in_service: ["quality_check", "ready_for_delivery", "estimate"],
  quality_check: ["ready_for_delivery", "in_service"],
  ready_for_delivery: ["delivered", "in_service"],
  delivered: [],
  rwr: [],
  cancelled: [],
};

export function canMoveStage(from: JobStage, to: JobStage): boolean {
  if (from === to) return true;
  if (CLOSED_STAGES.includes(from)) return false;
  if (to === "rwr" || to === "cancelled") return true;
  return NEXT[from].includes(to);
}

/** Locks the record for this change. `scope`: the caller's context (garage and branches) or a garage id (record-scope.ts). */
export async function lockJob(tx: Tx, scope: RecordScope, id: string): Promise<JobRow> {
  const { garageId, branchIds } = scopeOf(scope);
  const [row] = await tx
    .select()
    .from(job)
    .where(and(eq(job.id, id), eq(job.garageId, garageId), inBranches(job.branchId, branchIds)))
    .for("update");
  if (!row) throw new JobError("This job no longer exists.");
  return row;
}

export { addJobEvent };

/** Move the visit to another stage (validated), with a timeline entry. Returns the updated row. */
export async function setJobStage(tx: Tx, ctx: ServiceActor, current: JobRow, to: JobStage, message?: string): Promise<JobRow> {
  if (current.stage === to) return current;
  if (!canMoveStage(current.stage, to)) {
    throw new JobError(`${current.jobNumber} is ${JOB_STAGE_TAGS[current.stage].label.toLowerCase()}; it can't move to ${JOB_STAGE_TAGS[to].label.toLowerCase()}.`);
  }
  const closing = CLOSED_STAGES.includes(to);
  const [row] = await tx
    .update(job)
    .set({ stage: to, closedAt: closing && to !== "rwr" ? sql`now()` : current.closedAt, updatedAt: sql`now()` })
    .where(and(eq(job.id, current.id), eq(job.garageId, ctx.garage.id)))
    .returning();
  await addJobEvent(tx, ctx, current.id, "stage_changed", message ?? `Moved to ${JOB_STAGE_TAGS[to].label}`, { from: current.stage, to });
  return row!;
}

/** The vehicle's open visit, if any (one open job per vehicle). */
export async function findOpenJob(tx: DbOrTx, garageId: string, vehicleId: string) {
  const [row] = await tx
    .select({ id: job.id, jobNumber: job.jobNumber, stage: job.stage })
    .from(job)
    .where(and(eq(job.garageId, garageId), eq(job.vehicleId, vehicleId), notInArray(job.stage, CLOSED_STAGES)))
    .limit(1);
  return row ?? null;
}

export type CheckInInput = {
  branchId: string;
  customerId: string;
  vehicleId: string;
  source: (typeof job.source.enumValues)[number];
  /** The product line the job is for; left out, the branch's first one that uses job cards. */
  productKey?: JobProductKey;
  /** Required at Check-In; optional on Create Job Card (empty is stored as no complaint). */
  complaint: string;
  odometerIn: number;
  advisorStaffId?: string | null;
  /** Explicitly start a second visit while one is open (the UI warns first). */
  allowSecondOpenJob?: boolean;
  /** Someone other than the owner brought the vehicle. Never changes the owner or the billed customer. */
  broughtBy?: {
    customerId: string | null;
    name: string;
    phone: string | null;
    relation: NonNullable<(typeof job.broughtByRelation.enumValues)[number]>;
    authorized: boolean | null;
  } | null;
};

/**
 * Check a vehicle in: validates the customer, vehicle and branch belong to the garage, warns on
 * an existing open job, allocates the Job ID, and links a returning RWR customer to their
 * earlier visit (rwr_case → returned).
 */
export async function checkInVehicle(tx: Tx, ctx: ServiceActor, input: CheckInInput): Promise<{ id: string; jobNumber: string; reopenedFrom: string | null }> {
  const g = ctx.garage.id;
  const [v] = await tx
    .select({ id: vehicle.id, customerId: vehicle.customerId, registration: vehicle.registrationNo })
    .from(vehicle)
    .where(and(eq(vehicle.id, input.vehicleId), eq(vehicle.garageId, g), sql`${vehicle.deletedAt} is null`));
  if (!v) throw new JobError("Vehicle not found.");
  const [c] = await tx
    .select({ id: customer.id, name: customer.name })
    .from(customer)
    .where(and(eq(customer.id, input.customerId), eq(customer.garageId, g), sql`${customer.deletedAt} is null`));
  if (!c) throw new JobError("Customer not found.");
  const [b] = await tx
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.id, input.branchId), eq(branch.garageId, g), eq(branch.status, "active"), sql`${branch.deletedAt} is null`));
  if (!b) throw new JobError("Branch not found.");
  // The job's own branch decides, not the one the person has open.
  const product = newJobProduct((await readProducts(tx, g, b.id)).branchProducts, input.productKey);
  if ("error" in product) throw new JobError(product.error);
  if (input.advisorStaffId) {
    const [s] = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.id, input.advisorStaffId), eq(staff.garageId, g)));
    if (!s) throw new JobError("Service advisor not found.");
  }
  if (input.broughtBy?.customerId) {
    const [p] = await tx
      .select({ id: customer.id })
      .from(customer)
      .where(and(eq(customer.id, input.broughtBy.customerId), eq(customer.garageId, g), sql`${customer.deletedAt} is null`));
    if (!p) throw new JobError("The person who brought the vehicle is no longer a customer. Choose them again.");
  }
  if (!Number.isInteger(input.odometerIn) || input.odometerIn < 0) throw new JobError("Enter the odometer reading in km.");
  const complaint = input.complaint.trim() || null;

  // Serialise check-ins per vehicle so two desks can't open two visits at once.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`job:${v.id}`}))`);
  const open = await findOpenJob(tx, g, v.id);
  if (open && !input.allowSecondOpenJob) throw new JobError(`${v.registration} already has an open job, ${open.jobNumber}.`);

  // A returning RWR customer (whatever the follow-up said): link to the latest unreturned RWR visit of this vehicle.
  const [rwr] = await tx
    .select({ id: rwrCase.id, jobId: rwrCase.jobId, jobNumber: job.jobNumber })
    .from(rwrCase)
    .innerJoin(job, eq(job.id, rwrCase.jobId))
    .where(and(eq(rwrCase.garageId, g), eq(job.vehicleId, v.id), sql`${rwrCase.returnedJobId} is null`))
    .orderBy(sql`${rwrCase.createdAt} desc`)
    .limit(1);

  const jobNumber = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "job" });
  const [row] = await tx
    .insert(job)
    .values({
      garageId: g,
      branchId: b.id,
      productKey: product.line,
      jobNumber,
      customerId: c.id,
      vehicleId: v.id,
      source: input.source,
      complaint,
      odometerIn: input.odometerIn,
      advisorStaffId: input.advisorStaffId ?? null,
      broughtByCustomerId: input.broughtBy?.customerId ?? null,
      broughtByName: input.broughtBy?.name ?? null,
      broughtByPhone: input.broughtBy?.phone ?? null,
      broughtByRelation: input.broughtBy?.relation ?? null,
      broughtByAuthorized: input.broughtBy?.authorized ?? null,
      reopenedFromJobId: rwr?.jobId ?? null,
      createdBy: ctx.user.id,
    })
    .returning({ id: job.id });
  const jobId = row!.id;
  // The km received is now the vehicle's saved reading (prefills the next visit).
  await tx
    .update(vehicle)
    .set({ odometerKm: input.odometerIn })
    .where(and(eq(vehicle.id, v.id), eq(vehicle.garageId, g)));
  if (rwr) {
    await tx
      .update(rwrCase)
      .set({ followUpStatus: "returned", returnedJobId: jobId, updatedAt: sql`now()` })
      .where(and(eq(rwrCase.id, rwr.id), eq(rwrCase.garageId, ctx.garage.id)));
  }
  await addJobEvent(tx, ctx, jobId, "checked_in", rwr ? `Checked in again after RWR on ${rwr.jobNumber}` : "Checked in", {
    odometer: input.odometerIn,
    source: input.source,
    ...(input.broughtBy ? { broughtBy: { name: input.broughtBy.name, relation: input.broughtBy.relation } } : {}),
  });
  const by = input.broughtBy ? `, brought by ${input.broughtBy.name}` : "";
  await logActivity(tx, ctx, { action: "create", entityType: "job", entityId: jobId, summary: `Checked in ${v.registration} for ${c.name}${by} as ${jobNumber}` });
  await notify(tx, ctx, {
    event: "vehicle_checked_in",
    module: "check_in",
    branchId: b.id,
    title: `${v.registration} checked in`,
    body: `${jobNumber} · ${c.name}${rwr ? ` · returned after RWR on ${rwr.jobNumber}` : ""}`,
    entityType: "job",
    entityId: jobId,
  });
  return { id: jobId, jobNumber, reopenedFrom: rwr?.jobNumber ?? null };
}

const RWR_STAGE_OF: Partial<Record<JobStage, RwrStage>> = {
  checked_in: "check_in",
  inspection: "inspection",
  estimate: "estimate",
  in_service: "service_order",
  quality_check: "service_order",
  ready_for_delivery: "delivery",
};

/**
 * Return Without Repair from any open stage before exit: records the case, releases every
 * stock reservation on the job's sheets, marks open sheets RWR and moves the visit to RWR.
 */
export async function returnWithoutRepair(tx: Tx, ctx: ServiceActor, jobId: string, input: { reason: RwrReason; note?: string | null }) {
  const current = await lockJob(tx, ctx, jobId);
  const stage = RWR_STAGE_OF[current.stage];
  if (!stage) throw new JobError(`${current.jobNumber} is ${JOB_STAGE_TAGS[current.stage].label.toLowerCase()}; it can't be returned without repair.`);
  // Once the gate pass is out, the vehicle is on its way: no RWR from any screen.
  if (stage === "delivery") {
    const [d] = await tx.select({ status: delivery.status }).from(delivery).where(and(eq(delivery.garageId, ctx.garage.id), eq(delivery.jobId, jobId)));
    if (d?.status === "gate_pass_issued") throw new JobError(`A gate pass is issued for ${current.jobNumber}. It can't be returned without repair now.`);
  }
  if (input.reason === "other" && !input.note?.trim()) throw new JobError("Add a note for the reason.");
  await releaseWorkOrderReservations(tx, ctx, jobId, "rwr");
  await tx.insert(rwrCase).values({
    garageId: ctx.garage.id,
    jobId,
    stage,
    reason: input.reason,
    reasonNote: input.note?.trim() || null,
    raisedBy: ctx.user.id,
  });
  await setJobStage(tx, ctx, current, "rwr", `Return without repair: ${RWR_REASONS[input.reason].toLowerCase()}`);
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "job",
    entityId: jobId,
    summary: `Marked ${current.jobNumber} RWR at ${stage.replace("_", " ")} (${RWR_REASONS[input.reason].toLowerCase()})`,
  });
  await notify(tx, ctx, {
    event: "rwr",
    module: "rwr",
    branchId: current.branchId,
    severity: "warning",
    title: `${current.jobNumber} returned without repair`,
    body: RWR_REASONS[input.reason],
    entityType: "job",
    entityId: jobId,
  });
}
