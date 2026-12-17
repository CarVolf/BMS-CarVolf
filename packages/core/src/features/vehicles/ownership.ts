import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { customer, vehicle, vehicleOwnership } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";

export class OwnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnershipError";
  }
}

/**
 * The vehicle's current owner, with the vehicle row locked until the transaction ends, so an
 * owner change and a check-in can't interleave. Null when the vehicle is gone.
 */
export async function lockVehicleOwner(tx: Tx, garageId: string, vehicleId: string) {
  const [row] = await tx
    .select({ customerId: vehicle.customerId, registrationNo: vehicle.registrationNo })
    .from(vehicle)
    .where(and(eq(vehicle.id, vehicleId), eq(vehicle.garageId, garageId), isNull(vehicle.deletedAt)))
    .for("update");
  return row ?? null;
}

/**
 * Hands a vehicle to a new owner: closes the open vehicle_ownership row, opens one for the new
 * owner and moves vehicle.customer_id. Earlier rows, jobs and invoices keep their customer.
 * `expectedOwnerId` (optional) refuses the change if someone else changed the owner first.
 */
export async function transferOwnership(
  tx: Tx,
  ctx: Pick<GarageContext, "garage" | "user" | "staff">,
  input: { vehicleId: string; customerId: string; expectedOwnerId?: string },
): Promise<{ registrationNo: string; fromName: string; toName: string }> {
  const g = ctx.garage.id;
  const current = await lockVehicleOwner(tx, g, input.vehicleId);
  if (!current) throw new OwnershipError("This vehicle no longer exists.");
  if (input.expectedOwnerId && current.customerId !== input.expectedOwnerId) {
    throw new OwnershipError("This vehicle's owner was changed while you were working. Pick the vehicle again.");
  }
  const [[from], [to]] = await Promise.all([
    tx.select({ name: customer.name }).from(customer).where(and(eq(customer.id, current.customerId), eq(customer.garageId, g))),
    tx
      .select({ id: customer.id, name: customer.name })
      .from(customer)
      .where(and(eq(customer.id, input.customerId), eq(customer.garageId, g), isNull(customer.deletedAt))),
  ]);
  if (!to) throw new OwnershipError("That customer is no longer available.");
  if (current.customerId === to.id) throw new OwnershipError(`${to.name} already owns this vehicle.`);

  const now = new Date();
  await tx
    .update(vehicleOwnership)
    .set({ toAt: now })
    .where(and(eq(vehicleOwnership.garageId, g), eq(vehicleOwnership.vehicleId, input.vehicleId), isNull(vehicleOwnership.toAt)));
  await tx.insert(vehicleOwnership).values({ garageId: g, vehicleId: input.vehicleId, customerId: to.id, fromAt: now, changedBy: ctx.user.id });
  await tx.update(vehicle).set({ customerId: to.id }).where(and(eq(vehicle.id, input.vehicleId), eq(vehicle.garageId, g)));
  const fromName = from?.name ?? "the previous owner";
  await logActivity(tx, ctx, {
    action: "update",
    entityType: "vehicle",
    entityId: input.vehicleId,
    summary: `Owner changed from ${fromName} to ${to.name}`,
    before: { customerId: current.customerId },
    after: { customerId: to.id },
  });
  return { registrationNo: current.registrationNo, fromName, toName: to.name };
}
