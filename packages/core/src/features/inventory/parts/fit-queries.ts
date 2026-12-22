import "server-only";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { inventoryMasterFit, part, partCompatibility, vehicle, vehicleMake, vehicleModel, vehicleVariant } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../../server/db";
import { fitsLabel, type CarFit } from "../../job-sheets/fitment";

/*
 * Data for the part pickers' fitment (rules in job-sheets/fitment.ts). Garage-scoped: parts and
 * vehicles are this garage's own; the Vehicle Master and Inventory Master are platform-wide.
 */

export type PartFit = { modelIds: string[]; makeIds: string[]; fits: string };

/**
 * The models (and their makes) each of the garage's live parts fits, with the picker's label.
 * A part's own part_compatibility rows win; a part imported from the Inventory Master with none
 * of its own uses the master item's fits, so a model the garage removed on purpose stays removed.
 * Parts with neither are absent from the map.
 */
export async function partFitIndex(garageId: string, opts: { includeArchived?: boolean } = {}): Promise<Map<string, PartFit>> {
  const scope = opts.includeArchived ? eq(part.garageId, garageId) : liveInGarage(part, garageId);
  const cols = { partId: part.id, isUniversal: part.isUniversal, modelId: vehicleModel.id, makeId: vehicleMake.id, model: vehicleModel.name, make: vehicleMake.name };
  const [own, master] = await Promise.all([
    db
      .select(cols)
      .from(partCompatibility)
      .innerJoin(part, eq(part.id, partCompatibility.partId))
      .innerJoin(vehicleModel, eq(vehicleModel.id, partCompatibility.vehicleModelId))
      .innerJoin(vehicleMake, eq(vehicleMake.id, vehicleModel.makeId))
      .where(scope)
      .orderBy(asc(vehicleMake.name), asc(vehicleModel.name)),
    db
      .select(cols)
      .from(part)
      .innerJoin(inventoryMasterFit, eq(inventoryMasterFit.itemId, part.inventoryMasterId))
      .innerJoin(vehicleModel, eq(vehicleModel.id, inventoryMasterFit.vehicleModelId))
      .innerJoin(vehicleMake, eq(vehicleMake.id, vehicleModel.makeId))
      .where(
        and(
          scope,
          isNotNull(part.inventoryMasterId),
          eq(part.isUniversal, false),
          sql`not exists (select 1 from "part_compatibility" pc where pc."part_id" = "part"."id")`,
        ),
      )
      .orderBy(asc(vehicleMake.name), asc(vehicleModel.name)),
  ]);
  const rows = new Map<string, { isUniversal: boolean; fits: { modelId: string; makeId: string; make: string; model: string }[] }>();
  for (const r of [...own, ...master]) {
    const at = rows.get(r.partId) ?? { isUniversal: r.isUniversal, fits: [] };
    at.fits.push(r);
    rows.set(r.partId, at);
  }
  const out = new Map<string, PartFit>();
  for (const [id, r] of rows) {
    out.set(id, {
      modelIds: [...new Set(r.fits.map((f) => f.modelId))],
      makeIds: [...new Set(r.fits.map((f) => f.makeId))],
      fits: fitsLabel({ isUniversal: r.isUniversal, fits: r.fits }),
    });
  }
  return out;
}

/** A part's fitment fields for a picker option; universal parts say so even with no rows. */
export function fitOf(index: Map<string, PartFit>, p: { id: string; isUniversal: boolean }): PartFit {
  const f = index.get(p.id);
  if (p.isUniversal) return { modelIds: f?.modelIds ?? [], makeIds: f?.makeIds ?? [], fits: "Universal" };
  return f ?? { modelIds: [], makeIds: [], fits: "" };
}

const UNPLACED: CarFit = { modelId: null, makeId: null };

/**
 * Where each of the garage's vehicles sits in the Vehicle Master: through its variant when one was
 * picked, otherwise by matching its make and model as typed (case and spacing ignored), and by
 * make alone when the model isn't in the master. Vehicles of another garage come back unplaced.
 */
export async function vehicleFits(garageId: string, vehicleIds: readonly string[]): Promise<Map<string, CarFit>> {
  const out = new Map<string, CarFit>();
  const ids = [...new Set(vehicleIds)];
  if (ids.length === 0) return out;
  const cars = await db
    .select({ id: vehicle.id, make: vehicle.make, model: vehicle.model, modelId: vehicleModel.id, makeId: vehicleModel.makeId })
    .from(vehicle)
    .leftJoin(vehicleVariant, eq(vehicleVariant.id, vehicle.variantId))
    .leftJoin(vehicleModel, eq(vehicleModel.id, vehicleVariant.modelId))
    .where(liveInGarage(vehicle, garageId, inArray(vehicle.id, ids)));
  const typed = cars.filter((c) => !c.modelId);
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const makes = typed.length
    ? await db
        .select({ id: vehicleMake.id, name: vehicleMake.name })
        .from(vehicleMake)
        .where(inArray(sql`lower(${vehicleMake.name})`, [...new Set(typed.map((c) => norm(c.make)))]))
    : [];
  const makeIdOf = new Map(makes.map((m) => [norm(m.name), m.id]));
  const models = makes.length
    ? await db
        .select({ id: vehicleModel.id, makeId: vehicleModel.makeId, name: vehicleModel.name })
        .from(vehicleModel)
        .where(inArray(vehicleModel.makeId, makes.map((m) => m.id)))
    : [];
  const modelIdOf = new Map(models.map((m) => [`${m.makeId}|${norm(m.name)}`, m.id]));
  for (const c of cars) {
    if (c.modelId) {
      out.set(c.id, { modelId: c.modelId, makeId: c.makeId });
      continue;
    }
    const makeId = makeIdOf.get(norm(c.make)) ?? null;
    const modelId = makeId ? (modelIdOf.get(`${makeId}|${norm(c.model)}`) ?? null) : null;
    out.set(c.id, makeId ? { modelId, makeId } : UNPLACED);
  }
  return out;
}

/** One vehicle's place in the master (unplaced when its make isn't there); null when there is no vehicle. */
export async function vehicleFit(garageId: string, vehicleId: string | null | undefined): Promise<CarFit | null> {
  if (!vehicleId) return null;
  return (await vehicleFits(garageId, [vehicleId])).get(vehicleId) ?? UNPLACED;
}
