import "server-only";
import { eq } from "drizzle-orm";
import { customer, vehicle } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../server/db";
import type { Tx } from "../../server/db/types";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { lockVehicleOwner, OwnershipError, transferOwnership } from "../vehicles/ownership";
import type { BroughtByRelation, Party } from "../job-sheets/create-schema";
import { arriveForAppointment } from "../appointments/service";
import { checkInVehicle, findOpenJob, type CheckInInput } from "./service";

/*
 * Opening a visit from a vehicle: the part Create Job Card and Create Estimate share. planVisit
 * checks what the person chose before anything is written; openVisit does it inside the caller's
 * transaction, so the visit and its document are saved together or not at all.
 */

export type VisitValues = {
  vehicleId: string;
  odometerIn: number;
  source: CheckInInput["source"];
  /** The product line the job is for; left out, the branch's first one that uses job cards. */
  productKey?: CheckInInput["productKey"];
  complaint: string;
  advisorStaffId?: string;
  allowSecondOpenJob?: boolean;
  /** The booking it arrived for. */
  appointmentId?: string;
  party?: Party;
  expectedOwnerId?: string;
  partyCustomerId?: string;
  broughtByName?: string;
  broughtByPhone?: string;
  broughtByRelation?: BroughtByRelation;
  broughtByAuthorized?: boolean;
};

export type VisitPlan = {
  vehicle: { id: string; customerId: string; registrationNo: string };
  party: Party;
  /** Who is billed for this visit. */
  customerId: string;
  broughtBy: CheckInInput["broughtBy"];
};

type Refused = { ok: false; message: string; fieldErrors?: Record<string, string[]> };

const OWNER_CHANGED = {
  ok: false as const,
  message: "This vehicle's owner was changed while you were working. Pick the vehicle again.",
  fieldErrors: { vehicleId: ["Pick the vehicle again."] },
};

/**
 * Who is billed for this visit and who brought the vehicle, from the step 2 and 3 choices.
 * The owner always comes from the vehicle row; the client only names the other person.
 */
async function resolveParty(garageId: string, ownerId: string, v: VisitValues & { party: Party }): Promise<({ ok: true } & Pick<VisitPlan, "customerId" | "broughtBy">) | Refused> {
  const picked = v.partyCustomerId
    ? (
        await db
          .select({ id: customer.id, name: customer.name, phone: customer.phone })
          .from(customer)
          .where(liveInGarage(customer, garageId, eq(customer.id, v.partyCustomerId)))
      )[0]
    : undefined;
  if (v.partyCustomerId && !picked) return { ok: false, message: "That customer is no longer available. Search again.", fieldErrors: { partyCustomerId: ["Search for the customer again."] } };

  if (v.party === "same_owner") {
    if (picked && picked.id !== ownerId) {
      return { ok: false, message: `${picked.name} isn't the owner of this vehicle. Choose New Owner or Brought By.`, fieldErrors: { party: ["Choose how this customer is related to the vehicle."] } };
    }
    return { ok: true, customerId: ownerId, broughtBy: null };
  }
  if (v.party === "new_owner") {
    if (!picked) return { ok: false, message: "Choose the new owner.", fieldErrors: { partyCustomerId: ["Choose the new owner."] } };
    if (picked.id === ownerId) return { ok: false, message: `${picked.name} already owns this vehicle. Choose Same Owner.`, fieldErrors: { party: ["Choose Same Owner."] } };
    return { ok: true, customerId: picked.id, broughtBy: null };
  }
  // Brought by: the owner stays the owner and is billed. A linked profile supplies the name and mobile.
  if (picked?.id === ownerId) return { ok: false, message: `${picked.name} is the owner. Choose Same Owner, or enter the person who brought the vehicle.`, fieldErrors: { party: ["Choose Same Owner."] } };
  const name = picked?.name ?? v.broughtByName;
  if (!name || !v.broughtByRelation) return { ok: false, message: "Enter who brought the vehicle.", fieldErrors: { broughtByName: ["Enter who brought the vehicle."] } };
  return {
    ok: true,
    customerId: ownerId,
    broughtBy: {
      customerId: picked?.id ?? null,
      name,
      phone: picked?.phone ?? v.broughtByPhone ?? null,
      relation: v.broughtByRelation,
      authorized: v.broughtByAuthorized ?? null,
    },
  };
}

/**
 * Check the vehicle, its owner and who brought it. Comes back with `openJob` when the vehicle is
 * already on an open visit and the person hasn't said this is a second one.
 */
export async function planVisit(ctx: GarageContext, v: VisitValues): Promise<{ ok: true; plan: VisitPlan } | { ok: true; openJob: { id: string; jobNumber: string } } | Refused> {
  const g = ctx.garage.id;
  const party = v.party ?? "same_owner";
  if (party === "new_owner") {
    // Moving ownership is a vehicle edit, whoever does it and from wherever.
    try {
      await assertCan("vehicles", "edit");
    } catch (err) {
      if (err instanceof ForbiddenError) return { ok: false, message: "You can't change a vehicle's owner. Ask an Admin, or record who brought it instead." };
      throw err;
    }
  }
  const [veh] = await db
    .select({ id: vehicle.id, customerId: vehicle.customerId, registrationNo: vehicle.registrationNo })
    .from(vehicle)
    .where(liveInGarage(vehicle, g, eq(vehicle.id, v.vehicleId)));
  if (!veh) return { ok: false, message: "This vehicle is no longer in your garage. Search again.", fieldErrors: { vehicleId: ["Find the vehicle again."] } };
  if (v.expectedOwnerId && v.expectedOwnerId !== veh.customerId) return OWNER_CHANGED;
  const resolved = await resolveParty(g, veh.customerId, { ...v, party });
  if (!resolved.ok) return resolved;
  if (!v.allowSecondOpenJob) {
    // Friendly warning before the transaction; checkInVehicle re-checks under a lock.
    const open = await findOpenJob(db, g, veh.id);
    if (open) return { ok: true, openJob: { id: open.id, jobNumber: open.jobNumber } };
  }
  return { ok: true, plan: { vehicle: veh, party, customerId: resolved.customerId, broughtBy: resolved.broughtBy } };
}

/** Lock the vehicle, confirm the owner is still the one the advisor saw (or move it if sold), and check it in. */
export async function openVisit(tx: Tx, ctx: GarageContext, plan: VisitPlan, v: VisitValues) {
  const veh = plan.vehicle;
  if (plan.party === "new_owner") {
    await transferOwnership(tx, ctx, { vehicleId: veh.id, customerId: plan.customerId, expectedOwnerId: veh.customerId });
  } else {
    const now = await lockVehicleOwner(tx, ctx.garage.id, veh.id);
    if (!now || now.customerId !== veh.customerId) throw new OwnershipError(OWNER_CHANGED.message);
  }
  const visit = await checkInVehicle(tx, ctx, {
    branchId: ctx.branch.id,
    customerId: plan.customerId,
    broughtBy: plan.broughtBy,
    vehicleId: veh.id,
    source: v.appointmentId ? "appointment" : v.source,
    productKey: v.productKey,
    complaint: v.complaint,
    odometerIn: v.odometerIn,
    advisorStaffId: v.advisorStaffId ?? null,
    allowSecondOpenJob: v.allowSecondOpenJob,
  });
  if (v.appointmentId) await arriveForAppointment(tx, ctx, v.appointmentId, { jobId: visit.id, jobNumber: visit.jobNumber, vehicleId: veh.id, customerId: plan.customerId });
  return visit;
}
