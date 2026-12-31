import "server-only";
import { eq } from "drizzle-orm";
import { vehicle, vehicleMake, vehicleModel } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../server/db";
import { vehicleFit } from "../inventory/parts/fit-queries";
import { isCarSize, suggestCarSize, type CarSize } from "./car-size";

export type VehicleCarSize = { size: CarSize | null; /** Nobody has set it: it comes from the Vehicle Master. */ suggested: boolean };

/** The car size of one of the garage's vehicles: the one saved on it, else the Vehicle Master's. */
export async function carSizeOf(garageId: string, vehicleId: string | null | undefined): Promise<VehicleCarSize> {
  if (!vehicleId) return { size: null, suggested: false };
  const [row] = await db.select({ size: vehicle.carSize }).from(vehicle).where(liveInGarage(vehicle, garageId, eq(vehicle.id, vehicleId)));
  if (isCarSize(row?.size)) return { size: row.size, suggested: false };
  const fit = await vehicleFit(garageId, vehicleId);
  if (!fit?.modelId) return { size: null, suggested: false };
  const [model] = await db
    .select({ bodyType: vehicleModel.bodyType, segment: vehicleMake.segment })
    .from(vehicleModel)
    .innerJoin(vehicleMake, eq(vehicleMake.id, vehicleModel.makeId))
    .where(eq(vehicleModel.id, fit.modelId));
  const size = suggestCarSize(model ?? null);
  return { size, suggested: size !== null };
}
