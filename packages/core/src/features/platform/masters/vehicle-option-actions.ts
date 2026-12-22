"use server";

import { sql } from "drizzle-orm";
import { assertPlatform } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { countOf, deleteMaster, MASTER_TAGS, plural, refused, saveMaster } from "./server";
import { VEHICLE_OPTION_KINDS, vehicleOptionSchema, type VehicleOptionInput, type VehicleOptionKind } from "./schemas";
import { vehicleOptionSpec } from "./master-specs";
import { OPTION_LISTS } from "./vehicle-option-tables";

/*
 * Fuel types, transmissions and segments: Super Admins only, since every garage's vehicle form
 * reads them. The code is made from the name when the option is added and never changes, so a
 * rename only changes what screens show. Deleting is only for unused options; set others Inactive.
 */

const isKind = (k: string): k is VehicleOptionKind => (VEHICLE_OPTION_KINDS as readonly string[]).includes(k);

export async function saveVehicleOption(kind: VehicleOptionKind, id: string | null, input: VehicleOptionInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertPlatform("vehicle_master", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!isKind(kind)) return { ok: false, message: "Unknown list." };
  const parsed = vehicleOptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const spec = vehicleOptionSpec(kind, id, parsed.data);
  if ("fieldErrors" in spec) return { ok: false, message: "Check the highlighted fields.", fieldErrors: spec.fieldErrors };
  return saveMaster(ctx, spec);
}

/** Unused options only; the database refuses to drop a code that records still use. */
export async function deleteVehicleOption(kind: VehicleOptionKind, id: string): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertPlatform("vehicle_master", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!isKind(kind)) return { ok: false, message: "Unknown list." };
  const { table, entityType, noun, uses } = OPTION_LISTS[kind];
  return deleteMaster(ctx, {
    table,
    entityType,
    noun,
    id,
    label: (r) => String(r.name),
    tag: MASTER_TAGS.vehicles,
    // Never overridable: the code is a foreign key on every record that uses it.
    protect: async (tx) => {
      const n = await countOf(tx, sql`select ${uses} as n from ${table} where ${table.id} = ${id}`);
      return n ? `${plural(n, "record")} use it, so it can't be deleted. Set it to Inactive instead; it then stops appearing for new entries.` : null;
    },
    inUse: async () => null,
  });
}
