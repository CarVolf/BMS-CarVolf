"use server";

import { emailAfterResponse } from "../../server/email/later";
import { emailJobUpdate } from "../../server/email/customer";
import { eq } from "drizzle-orm";
import { db } from "../../server/db";
import { vehicle } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { StockError } from "../../server/inventory/stock";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { checkInVehicle, findOpenJob, JobError, lockJob, returnWithoutRepair, setJobStage } from "../jobs/service";
import { InspectionError, startInspection } from "../inspections/service";
import { startInspectionSchema, type StartInspectionInput } from "../inspections/schemas";
import { arriveForAppointment } from "../appointments/service";
import { searchVehicles } from "./queries";
import { checkInSchema, rwrSchema, type CheckInInput, type CheckInVehicleOption, type RwrInput } from "./schemas";

/*
 * Check-In actions: assertCan("check_in", …) first, Zod, then one transaction in the shared
 * service (which writes job_event and activity_log). Rule violations come back as a message.
 */

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const GONE = "This job no longer exists.";

function known(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError || err instanceof JobError || err instanceof InspectionError || err instanceof StockError) return { ok: false, message: err.message };
  throw err;
}

/** "create" on Check-In, Job Cards or Estimates: each opens a visit from the same vehicle search. */
async function assertCanOpenVisit() {
  for (const key of ["check_in", "job_sheets"] as const) {
    try {
      return await assertCan(key, "create");
    } catch (err) {
      if (!(err instanceof ForbiddenError)) throw err;
    }
  }
  return assertCan("estimates", "create");
}

/** Vehicle search for New Check-In, Create Job Card and Create Estimate: registration, owner mobile or owner name. */
export async function searchCheckInVehicles(q: string): Promise<ActionResult<CheckInVehicleOption[]>> {
  try {
    const ctx = await assertCanOpenVisit();
    if (typeof q !== "string") return { ok: true, data: [] };
    return { ok: true, data: await searchVehicles(ctx.garage.id, q) };
  } catch (err) {
    return known(err);
  }
}

type CheckInResult = { id: string; jobNumber: string; reopenedFrom: string | null } | { openJob: { jobNumber: string } };

export async function checkIn(input: CheckInInput): Promise<ActionResult<CheckInResult>> {
  try {
    const ctx = await assertCan("check_in", "create");
    const parsed = checkInSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const v = parsed.data;
    // The owner comes from the vehicle record, never from the client.
    const [veh] = await db
      .select({ id: vehicle.id, customerId: vehicle.customerId })
      .from(vehicle)
      .where(liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, v.vehicleId)));
    if (!veh) return { ok: false, message: "This vehicle is no longer in your garage. Search again.", fieldErrors: { vehicleId: ["Find the vehicle again."] } };

    if (!v.allowSecondOpenJob) {
      // Friendly warning before the transaction; checkInVehicle re-checks under a lock.
      const open = await db.transaction((tx) => findOpenJob(tx, ctx.garage.id, veh.id));
      if (open) return { ok: true, data: { openJob: { jobNumber: open.jobNumber } } };
    }

    const r = await db.transaction(async (tx) => {
      const visit = await checkInVehicle(tx, ctx, {
        branchId: ctx.branch.id,
        customerId: veh.customerId,
        vehicleId: veh.id,
        source: v.appointmentId ? "appointment" : v.source,
        productKey: v.productKey,
        complaint: v.complaint,
        odometerIn: v.odometerIn,
        advisorStaffId: v.advisorStaffId ?? null,
        allowSecondOpenJob: v.allowSecondOpenJob,
      });
      if (v.appointmentId) await arriveForAppointment(tx, ctx, v.appointmentId, { jobId: visit.id, jobNumber: visit.jobNumber, vehicleId: veh.id, customerId: veh.customerId });
      return visit;
    });
    emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "checked_in", { jobId: r.id }));
    const message = r.reopenedFrom ? `Checked in as ${r.jobNumber}. Linked to the earlier RWR visit ${r.reopenedFrom}.` : `Checked in as ${r.jobNumber}.`;
    return { ok: true, data: r, message };
  } catch (err) {
    return known(err);
  }
}

/** Decision 1: open an inspection with the default checklist and move the job to Inspection. */
export async function sendToInspection(jobId: string, input: StartInspectionInput): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await assertCan("check_in", "edit");
    if (!isUuid(jobId)) return { ok: false, message: GONE };
    const parsed = startInspectionSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const r = await db.transaction((tx) => startInspection(tx, ctx, jobId, { ...parsed.data, inspectorStaffId: parsed.data.inspectorStaffId ?? null }));
    return { ok: true, data: { id: r.id }, message: `Inspection ${r.number} started.` };
  } catch (err) {
    return known(err);
  }
}

/** Decision 2: move the job to Estimate; the client then opens /estimates/new?job=<id>. */
export async function sendToEstimate(jobId: string): Promise<ActionResult> {
  try {
    const ctx = await assertCan("check_in", "edit");
    if (!isUuid(jobId)) return { ok: false, message: GONE };
    const number = await db.transaction(async (tx) => {
      const current = await lockJob(tx, ctx, jobId);
      if (current.stage !== "checked_in") throw new JobError(`${current.jobNumber} has already moved on from check-in.`);
      await setJobStage(tx, ctx, current, "estimate", "Sent to estimate");
      await logActivity(tx, ctx, { action: "status_change", entityType: "job", entityId: jobId, summary: `Sent ${current.jobNumber} to estimate` });
      return current.jobNumber;
    });
    return { ok: true, data: undefined, message: `${number} sent to estimate.` };
  } catch (err) {
    return known(err);
  }
}

/** Decision 3: Return Without Repair with a reason (note required for "Other"). */
export async function returnJobWithoutRepair(jobId: string, input: RwrInput): Promise<ActionResult> {
  try {
    const ctx = await assertCan("check_in", "edit");
    if (!isUuid(jobId)) return { ok: false, message: GONE };
    const parsed = rwrSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, jobId, { reason: parsed.data.reason, note: parsed.data.note ?? null }));
    return { ok: true, data: undefined, message: "Marked return without repair." };
  } catch (err) {
    return known(err);
  }
}
