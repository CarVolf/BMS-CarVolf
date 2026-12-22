import "server-only";
import { eq } from "drizzle-orm";
import type { Tx } from "../../../server/db/types";
import { fuelMaster, transmissionMaster, vehicleSegmentMaster } from "@bms-carvolf/database/schema";
import type { VehicleOptionKind } from "./schemas";

/*
 * The lists behind the Segment, Fuel and Transmission fields of the Vehicle Master and the garages'
 * vehicle forms. Records store the code. No screen edits them (removed from Master DB on
 * 22 Dec 2026); a migration adds or changes an entry.
 */
export const OPTION_LISTS = {
  fuel: { table: fuelMaster, noun: "fuel type" },
  transmission: { table: transmissionMaster, noun: "transmission" },
  segment: { table: vehicleSegmentMaster, noun: "segment" },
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
