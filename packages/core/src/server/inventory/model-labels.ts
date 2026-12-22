import "server-only";
import { eq } from "drizzle-orm";
import { vehicleMake, vehicleModel } from "@bms-carvolf/database/schema";
import { db } from "../db";
import type { DbOrTx } from "../db/types";
import { partNameWithModels } from "../../features/inventory/parts/part-name";

/** "Make Model" for every vehicle model, inactive ones included, keyed by model id. Not cached (React's cache() does nothing in a server action): read it once and pass it on. */
export async function vehicleModelLabels(conn: DbOrTx = db): Promise<Map<string, string>> {
  const rows = await conn
    .select({ id: vehicleModel.id, make: vehicleMake.name, model: vehicleModel.name })
    .from(vehicleModel)
    .leftJoin(vehicleMake, eq(vehicleMake.id, vehicleModel.makeId));
  return new Map(rows.map((r) => [r.id, `${r.make ?? ""} ${r.model}`.trim()]));
}

/** The name to save for a part or master item: its own name plus the models it fits (none when universal). `labels` comes from vehicleModelLabels. */
export function nameWithModels(name: string, isUniversal: boolean, modelIds: readonly string[], labels: ReadonlyMap<string, string>): string {
  const fits = isUniversal ? [] : modelIds.map((id) => labels.get(id)).filter((l): l is string => Boolean(l));
  return partNameWithModels(name, fits, new Set(labels.values()));
}
