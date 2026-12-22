import "server-only";
import { sql } from "drizzle-orm";
import { db } from "../../../server/db";
import type { DbOrTx } from "../../../server/db/types";
import { IMPORT_LISTS, type MasterListKind } from "./import-columns";
import { bpToGst } from "./import-format";
import { paiseToRupeesInput } from "./schemas";
import { OPTION_LISTS } from "./vehicle-option-tables";

/*
 * A master list as CSV rows in its import columns (import-columns.ts), so the file can be edited
 * and imported back unchanged. Every row of the list, not a filtered view.
 */

type Cell = string | number | null;
const yn = (b: boolean) => (b ? "Yes" : "No");
const cap = (s: string | null) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
const rupees = (p: number | null) => (p == null ? "" : paiseToRupeesInput(p));

async function rows<T extends Record<string, unknown>>(x: DbOrTx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await x.execute(query)).rows as T[];
}

const BUILDERS: Record<MasterListKind, (x: DbOrTx) => Promise<Cell[][]>> = {
  inventory: async (x) =>
    (
      await rows<{
        part_number: string; name: string; type: string; category: string | null; brand: string | null; unit: string; hsn_code: string | null;
        tax_rate: number; mrp: string | null; selling_price: string | null; is_universal: boolean; fits: string | null; is_active: boolean; description: string | null;
      }>(x, sql`
        select i.part_number, i.name, i.type, c.name as category, b.name as brand, i.unit, i.hsn_code, i.tax_rate, i.mrp, i.selling_price,
          i.is_universal, i.is_active, i.description,
          (select string_agg(mk.name || ' - ' || m.name, '; ' order by mk.name, m.name)
             from inventory_master_fit f join vehicle_model m on m.id = f.vehicle_model_id join vehicle_make mk on mk.id = m.make_id
             where f.item_id = i.id) as fits
        from inventory_master i
        left join part_category_master c on c.id = i.category_id
        left join part_brand_master b on b.id = i.brand_id
        order by i.part_number`)
    ).map((r) => [
      r.part_number, r.name, cap(r.type), r.category, r.brand, r.unit, r.hsn_code, bpToGst(r.tax_rate),
      rupees(r.mrp == null ? null : Number(r.mrp)), rupees(r.selling_price == null ? null : Number(r.selling_price)),
      yn(r.is_universal), r.fits, yn(r.is_active), r.description,
    ]),
  partCategories: async (x) =>
    (await rows<{ name: string; hsn_code: string | null; default_tax_rate: number | null }>(x, sql`select name, hsn_code, default_tax_rate from part_category_master order by name`)).map((r) => [
      r.name, r.hsn_code, bpToGst(r.default_tax_rate),
    ]),
  partBrands: async (x) => (await rows<{ name: string; is_oem: boolean }>(x, sql`select name, is_oem from part_brand_master order by name`)).map((r) => [r.name, yn(r.is_oem)]),
  facilities: async (x) => (await rows<{ name: string }>(x, sql`select name from facility_master order by sort_order, name`)).map((r) => [r.name]),
  services: async (x) =>
    (
      await rows<{ category: string; name: string; description: string | null; sac_code: string | null; default_price: string; default_minutes: number; tax_rate: number; status: string }>(x, sql`
        select c.name as category, s.name, s.description, s.sac_code, s.default_price, s.default_minutes, s.tax_rate, s.status
        from service_master s join service_category c on c.id = s.category_id
        order by c.sort_order, c.name, s.sort_order, s.name`)
    ).map((r) => [r.category, r.name, r.description, r.sac_code, rupees(Number(r.default_price)), r.default_minutes, bpToGst(r.tax_rate), cap(r.status)]),
  makes: async (x) =>
    (
      await rows<{ name: string; segment: string; country: string | null; status: string }>(x, sql`
        select m.name, coalesce(s.name, m.segment) as segment, m.country, m.status
        from vehicle_make m left join vehicle_segment_master s on s.code = m.segment order by m.name`)
    ).map((r) => [r.name, r.segment, r.country, cap(r.status)]),
  models: async (x) =>
    (
      await rows<{ make: string; name: string; body_type: string | null; launch_year: number | null; status: string }>(x, sql`
        select mk.name as make, m.name, m.body_type, m.launch_year, m.status
        from vehicle_model m join vehicle_make mk on mk.id = m.make_id order by mk.name, m.name`)
    ).map((r) => [r.make, r.name, r.body_type, r.launch_year, cap(r.status)]),
  variants: async (x) =>
    (
      await rows<{ make: string; model: string; name: string; fuel: string; transmission: string; engine_cc: number | null; status: string }>(x, sql`
        select mk.name as make, m.name as model, v.name, coalesce(f.name, v.fuel) as fuel, coalesce(t.name, v.transmission) as transmission, v.engine_cc, v.status
        from vehicle_variant v
        join vehicle_model m on m.id = v.model_id
        join vehicle_make mk on mk.id = m.make_id
        left join fuel_master f on f.code = v.fuel
        left join transmission_master t on t.code = v.transmission
        order by mk.name, m.name, v.name`)
    ).map((r) => [r.make, r.model, r.name, r.fuel, r.transmission, r.engine_cc, cap(r.status)]),
  fuel: (x) => optionRows(x, "fuel"),
  transmission: (x) => optionRows(x, "transmission"),
  segment: (x) => optionRows(x, "segment"),
  states: async (x) =>
    (await rows<{ name: string; code: string; gst_code: string; is_union_territory: boolean }>(x, sql`select name, code, gst_code, is_union_territory from state order by name`)).map((r) => [
      r.name, r.code, r.gst_code, yn(r.is_union_territory),
    ]),
  cities: async (x) =>
    (await rows<{ state: string; name: string }>(x, sql`select s.name as state, c.name from city c join state s on s.id = c.state_id order by s.name, c.name`)).map((r) => [r.state, r.name]),
};

async function optionRows(x: DbOrTx, kind: "fuel" | "transmission" | "segment"): Promise<Cell[][]> {
  const { table } = OPTION_LISTS[kind];
  const all = await x.select({ name: table.name, status: table.status }).from(table).orderBy(table.sortOrder, table.name);
  return all.map((r) => [r.name, cap(r.status)]);
}

/** `on`: read inside a transaction (tests), instead of the app's pool. */
export async function masterExport(kind: MasterListKind, on: DbOrTx = db): Promise<{ header: string[]; rows: Cell[][] }> {
  return { header: IMPORT_LISTS[kind].columns.map((c) => c.header), rows: await BUILDERS[kind](on) };
}
