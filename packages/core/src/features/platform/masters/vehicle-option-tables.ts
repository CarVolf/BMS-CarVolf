import "server-only";
import { eq, sql } from "drizzle-orm";
import type { Tx } from "../../../server/db/types";
import { fuelMaster, transmissionMaster, vehicleSegmentMaster } from "@bms-carvolf/database/schema";
import type { VehicleOptionKind } from "./schemas";

/*
 * The three Vehicle Master option lists and where their codes are used. Records store the code,
 * so "uses" counts every row that points at it (any garage); a used option can't be deleted.
 */
export const OPTION_LISTS = {
  fuel: {
    table: fuelMaster,
    entityType: "fuel_master",
    noun: "fuel type",
    title: "Fuel Types",
    // tenant-scope: console count across every garage's vehicles.
    uses: sql<number>`((select count(*) from vehicle v where v.fuel = "fuel_master"."code") + (select count(*) from vehicle_variant vv where vv.fuel = "fuel_master"."code"))::int`,
  },
  transmission: {
    table: transmissionMaster,
    entityType: "transmission_master",
    noun: "transmission",
    title: "Transmissions",
    // tenant-scope: console count across every garage's vehicles.
    uses: sql<number>`((select count(*) from vehicle v where v.transmission = "transmission_master"."code") + (select count(*) from vehicle_variant vv where vv.transmission = "transmission_master"."code"))::int`,
  },
  segment: {
    table: vehicleSegmentMaster,
    entityType: "vehicle_segment_master",
    noun: "segment",
    title: "Segments",
    uses: sql<number>`(select count(*) from vehicle_make m where m.segment = "vehicle_segment_master"."code")::int`,
  },
} as const satisfies Record<VehicleOptionKind, unknown>;

/**
 * Why a submitted code can't be saved on a make or variant: not in its list, or set Inactive.
 * Keeping the value the row already has is allowed, so old rows stay editable.
 */
export async function optionProblem(tx: Tx, kind: VehicleOptionKind, code: string, keep?: string | null): Promise<string | null> {
  const { table, noun } = OPTION_LISTS[kind];
  const [row] = await tx.select({ status: table.status }).from(table).where(eq(table.code, code)).limit(1);
  if (!row) return `Choose a ${noun} from the list.`;
  if (row.status === "inactive" && code !== keep) return `This ${noun} is inactive. Choose another.`;
  return null;
}
