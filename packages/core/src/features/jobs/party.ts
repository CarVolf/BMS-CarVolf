import "server-only";
import { eq } from "drizzle-orm";
import { customer } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../server/db";
import type { Tx } from "../../server/db/types";
import type { BroughtByRelation, Party } from "../job-sheets/create-schema";
import { lockVehicleOwner, OwnershipError, transferOwnership } from "../vehicles/ownership";
import type { CheckInInput, ServiceActor } from "./service";

/*
 * Who is billed for a visit and who brought the vehicle: the customer and ownership steps that Create
 * Job Card and New Claim share. Callers check the right first, vehicles edit for a new owner.
 */

export const OWNER_CHANGED = {
  ok: false as const,
  message: "This vehicle's owner was changed while you were working. Pick the vehicle again.",
  fieldErrors: { vehicleId: ["Pick the vehicle again."] },
};

export const OWNER_RIGHT_NEEDED = "You can't change a vehicle's owner. Ask an Admin, or record who brought it instead.";

type PartyChoice = {
  party: Party;
  partyCustomerId?: string;
  broughtByName?: string;
  broughtByPhone?: string;
  broughtByRelation?: BroughtByRelation;
  broughtByAuthorized?: boolean;
};

type ResolvedParty = { ok: true; customerId: string; broughtBy: CheckInInput["broughtBy"] } | { ok: false; message: string; fieldErrors?: Record<string, string[]> };

/**
 * Who is billed for this visit and who brought the vehicle, from the step 2 and 3 choices.
 * The owner always comes from the vehicle row; the client only names the other person.
 */
export async function resolveParty(garageId: string, ownerId: string, v: PartyChoice): Promise<ResolvedParty> {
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

/** Locks the vehicle and confirms the owner is still the one the person saw, then moves it if it was sold. */
export async function settleOwner(tx: Tx, ctx: ServiceActor, veh: { id: string; customerId: string }, party: Party, customerId: string): Promise<void> {
  if (party === "new_owner") {
    await transferOwnership(tx, ctx, { vehicleId: veh.id, customerId, expectedOwnerId: veh.customerId });
    return;
  }
  const now = await lockVehicleOwner(tx, ctx.garage.id, veh.id);
  if (!now || now.customerId !== veh.customerId) throw new OwnershipError(OWNER_CHANGED.message);
}
