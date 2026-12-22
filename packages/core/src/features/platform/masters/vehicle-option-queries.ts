import "server-only";
import { asc } from "drizzle-orm";
import { db } from "../../../server/db";
import { requirePlatform } from "../../../server/auth/session";
import type { MasterStatus, VehicleOptionKind } from "./schemas";
import { OPTION_LISTS } from "./vehicle-option-tables";

/** One fuel type, transmission or segment, and how many records use its code. */
export type VehicleOptionRow = { id: string; code: string; name: string; status: MasterStatus; uses: number };

/** Master DB → Vehicle Master → Options: all three lists, in their set order. */
export async function listVehicleOptions(): Promise<Record<VehicleOptionKind, VehicleOptionRow[]>> {
  await requirePlatform("vehicle_master");
  const read = (kind: VehicleOptionKind) => {
    const { table, uses } = OPTION_LISTS[kind];
    return db
      .select({ id: table.id, code: table.code, name: table.name, status: table.status, uses })
      .from(table)
      .orderBy(asc(table.sortOrder), asc(table.name));
  };
  const [fuel, transmission, segment] = await Promise.all([read("fuel"), read("transmission"), read("segment")]);
  return { fuel, transmission, segment };
}
