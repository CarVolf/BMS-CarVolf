import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { vehicleMake, vehicleModel } from "@bms-carvolf/database/schema";
import { db } from "../db";
import { partNameWithModels } from "../../features/inventory/parts/part-name";

/** "Make Model" for every vehicle model, inactive ones included, keyed by model id. Read once per request, so an import doesn't query it per row. */
export const vehicleModelLabels = cache(async (): Promise<Map<string, string>> => {
  const rows = await db
    .select({ id: vehicleModel.id, make: vehicleMake.name, model: vehicleModel.name })
    .from(vehicleModel)
    .leftJoin(vehicleMake, eq(vehicleMake.id, vehicleModel.makeId));
  return new Map(rows.map((r) => [r.id, `${r.make ?? ""} ${r.model}`.trim()]));
});

/** The name to save for a part or master item: its own name plus the models it fits (none when universal). */
export async function nameWithModels(name: string, isUniversal: boolean, modelIds: readonly string[]): Promise<string> {
  const labels = await vehicleModelLabels();
  const fits = isUniversal ? [] : modelIds.map((id) => labels.get(id)).filter((l): l is string => Boolean(l));
  return partNameWithModels(name, fits, new Set(labels.values()));
}
