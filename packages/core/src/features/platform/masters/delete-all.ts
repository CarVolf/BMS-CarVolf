import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import type { Tx } from "../../../server/db/types";
import { countOf, lockMaster, MASTER_TAGS, plural } from "./server";
import { OPTION_LISTS } from "./vehicle-option-tables";
import { DELETE_ALL_KINDS, type DeleteAllKind } from "./schemas";

/*
 * "Delete all" for one master list (Super Admins only; the action checks the role). It clears the
 * whole table, not the filtered view, and follows the same rules as a Super Admin's single delete:
 *
 *   - garage records keep their own copy of the name and lose the link (ON DELETE SET NULL);
 *   - rows nothing may override stay: states on invoices (tax records) and fuel types,
 *     transmissions and segments that records still use (their code is a restrict foreign key);
 *   - rows that hang under a deleted row go first (a make's models and variants, a state's cities,
 *     a category's services), since those links are restrict.
 *
 * `preview` counts what `run` will do, for the confirm dialog; `run` does it inside one
 * transaction with every affected master locked.
 */

export type DeleteAllPreview = { title: string; deletes: string[]; keeps: string[]; effects: string[] };

type Spec = {
  area: PlatformArea;
  /** Audit entity type; also the lock keys for every table the delete touches. */
  entityType: string;
  locks: string[];
  title: string;
  /** What garages and other masters lose, shown in the dialog. */
  effects: string[];
  preview: (tx: Tx) => Promise<{ deletes: string[]; keeps: string[] }>;
  /** Deletes, returns the parts of the summary ("12 makes", "kept 2 states on invoices"). */
  run: (tx: Tx) => Promise<{ deleted: string[]; kept: string[] }>;
  tag?: string;
};

const n = (tx: Tx, q: SQL) => countOf(tx, q);
const del = async (tx: Tx, q: SQL) => (await tx.execute(q)).rowCount ?? 0;
const nonZero = (parts: [number, string, string?][]) => parts.filter(([c]) => c > 0).map(([c, one, many]) => plural(c, one, many));

const FIT_NOTE = "Part fits that garages and the Inventory Master set on these models are removed.";
const VEHICLE_NOTE = "Garage vehicles keep their details but lose the link to the variant.";

function vehicleSpec(level: "make" | "model" | "variant"): Spec {
  const makes = level === "make";
  const models = level !== "variant";
  return {
    area: "vehicle_master",
    entityType: `vehicle_${level}`,
    locks: ["vehicle_make", "vehicle_model", "vehicle_variant"],
    title: makes ? "all manufacturers, models and variants" : models ? "all models and variants" : "all variants",
    effects: models ? [VEHICLE_NOTE, FIT_NOTE] : [VEHICLE_NOTE],
    tag: MASTER_TAGS.vehicles,
    preview: async (tx) => ({
      deletes: nonZero([
        [makes ? await n(tx, sql`select count(*) as n from vehicle_make`) : 0, "manufacturer"],
        [models ? await n(tx, sql`select count(*) as n from vehicle_model`) : 0, "model"],
        [await n(tx, sql`select count(*) as n from vehicle_variant`), "variant"],
      ]),
      keeps: [],
    }),
    run: async (tx) => {
      const variants = await del(tx, sql`delete from vehicle_variant`);
      const modelsN = models ? await del(tx, sql`delete from vehicle_model`) : 0;
      const makesN = makes ? await del(tx, sql`delete from vehicle_make`) : 0;
      return { deleted: nonZero([[makesN, "manufacturer"], [modelsN, "model"], [variants, "variant"]]), kept: [] };
    },
  };
}

function optionSpec(kind: "fuel" | "transmission" | "segment"): Spec {
  const { entityType, noun, uses } = OPTION_LISTS[kind];
  const table = sql.raw(`"${entityType}"`);
  return {
    area: "vehicle_master",
    entityType,
    locks: [entityType],
    title: `all ${noun}s`,
    effects: [`A ${noun} that vehicles or the Vehicle Master still use stays; set it to Inactive instead.`],
    tag: MASTER_TAGS.vehicles,
    preview: async (tx) => ({
      deletes: nonZero([[await n(tx, sql`select count(*) as n from ${table} where ${uses} = 0`), noun]]),
      keeps: nonZero([[await n(tx, sql`select count(*) as n from ${table} where ${uses} > 0`), `${noun} in use`, `${noun}s in use`]]),
    }),
    run: async (tx) => {
      const kept = await n(tx, sql`select count(*) as n from ${table} where ${uses} > 0`);
      const deleted = await del(tx, sql`delete from ${table} where ${uses} = 0`);
      return { deleted: nonZero([[deleted, noun]]), kept: nonZero([[kept, `${noun} in use`, `${noun}s in use`]]) };
    },
  };
}

/** States used as an invoice's place of supply: tax records, so they stay. */
const ON_INVOICE = sql`exists (select 1 from invoice i where i.place_of_supply_state_id = state.id)`;

const SPECS: Record<DeleteAllKind, Spec> = {
  services: {
    area: "service_master",
    entityType: "service_master",
    locks: ["service_category", "service_master"],
    title: "all service categories and services",
    effects: [
      "Garages keep their copies of these services (old estimates, job cards and invoices point at them), but the copies no longer follow the master.",
      "Plans lose their service lists, and services lose their part types.",
    ],
    preview: async (tx) => ({
      deletes: nonZero([
        [await n(tx, sql`select count(*) as n from service_category`), "category", "categories"],
        [await n(tx, sql`select count(*) as n from service_master`), "service"],
      ]),
      keeps: [],
    }),
    run: async (tx) => {
      const services = await del(tx, sql`delete from service_master`);
      const categories = await del(tx, sql`delete from service_category`);
      return { deleted: nonZero([[categories, "category", "categories"], [services, "service"]]), kept: [] };
    },
  },
  facilities: {
    area: "service_master",
    entityType: "facility_master",
    locks: ["facility_master"],
    title: "all facilities",
    effects: ["Every branch's facility list is cleared of these facilities."],
    preview: async (tx) => ({ deletes: nonZero([[await n(tx, sql`select count(*) as n from facility_master`), "facility", "facilities"]]), keeps: [] }),
    run: async (tx) => {
      // tenant-scope: console change to every garage's branch facility list, by facility name.
      const branches = await del(
        tx,
        sql`update branch set details = jsonb_set(details, '{facilities}', coalesce((
            select jsonb_agg(f) from jsonb_array_elements_text(details->'facilities') f
            where f not in (select name from facility_master)), '[]'::jsonb))
          where coalesce(details->'facilities', '[]'::jsonb) ?| (select coalesce(array_agg(name), '{}') from facility_master)`,
      );
      const facilities = await del(tx, sql`delete from facility_master`);
      return { deleted: nonZero([[facilities, "facility", "facilities"], [branches, "branch list cleared", "branch lists cleared"]]), kept: [] };
    },
  },
  makes: vehicleSpec("make"),
  models: vehicleSpec("model"),
  variants: vehicleSpec("variant"),
  fuel: optionSpec("fuel"),
  transmission: optionSpec("transmission"),
  segment: optionSpec("segment"),
  states: {
    area: "locations",
    entityType: "state",
    locks: ["state", "city"],
    title: "all states and cities",
    effects: [
      "Garage branches and customers keep their addresses but lose the link to the state and city.",
      "States used as an invoice's place of supply stay: invoices are tax records.",
    ],
    tag: MASTER_TAGS.locations,
    preview: async (tx) => ({
      deletes: nonZero([
        [await n(tx, sql`select count(*) as n from state where not ${ON_INVOICE}`), "state"],
        [await n(tx, sql`select count(*) as n from city`), "city", "cities"],
      ]),
      keeps: nonZero([[await n(tx, sql`select count(*) as n from state where ${ON_INVOICE}`), "state on invoices", "states on invoices"]]),
    }),
    run: async (tx) => {
      const kept = await n(tx, sql`select count(*) as n from state where ${ON_INVOICE}`);
      const cities = await del(tx, sql`delete from city`);
      const states = await del(tx, sql`delete from state where not ${ON_INVOICE}`);
      return {
        deleted: nonZero([[states, "state"], [cities, "city", "cities"]]),
        kept: nonZero([[kept, "state on invoices", "states on invoices"]]),
      };
    },
  },
  cities: {
    area: "locations",
    entityType: "city",
    locks: ["city"],
    title: "all cities",
    effects: ["Garage branches and customers keep their addresses but lose the link to the city."],
    tag: MASTER_TAGS.locations,
    preview: async (tx) => ({ deletes: nonZero([[await n(tx, sql`select count(*) as n from city`), "city", "cities"]]), keeps: [] }),
    run: async (tx) => ({ deleted: nonZero([[await del(tx, sql`delete from city`), "city", "cities"]]), kept: [] }),
  },
  partCategories: {
    area: "parts_master",
    entityType: "part_category_master",
    locks: ["part_category_master"],
    title: "all part categories",
    effects: [
      "Garage parts and Inventory Master items keep their details but lose their category.",
      "Services in the Service Master lose the part types they need.",
    ],
    preview: async (tx) => ({ deletes: nonZero([[await n(tx, sql`select count(*) as n from part_category_master`), "part category", "part categories"]]), keeps: [] }),
    run: async (tx) => ({ deleted: nonZero([[await del(tx, sql`delete from part_category_master`), "part category", "part categories"]]), kept: [] }),
  },
  partBrands: {
    area: "parts_master",
    entityType: "part_brand_master",
    locks: ["part_brand_master"],
    title: "all brands",
    effects: ["Garage parts and Inventory Master items keep their details but lose their brand."],
    preview: async (tx) => ({ deletes: nonZero([[await n(tx, sql`select count(*) as n from part_brand_master`), "brand"]]), keeps: [] }),
    run: async (tx) => ({ deleted: nonZero([[await del(tx, sql`delete from part_brand_master`), "brand"]]), kept: [] }),
  },
  inventory: {
    area: "parts_master",
    entityType: "inventory_master",
    locks: ["inventory_master"],
    title: "all Inventory Master items",
    effects: ["Garages keep the parts they imported, with their own price and stock, but those parts lose the link to the master item."],
    preview: async (tx) => ({ deletes: nonZero([[await n(tx, sql`select count(*) as n from inventory_master`), "item"]]), keeps: [] }),
    run: async (tx) => ({ deleted: nonZero([[await del(tx, sql`delete from inventory_master`), "item"]]), kept: [] }),
  },
};

export const isDeleteAllKind = (k: unknown): k is DeleteAllKind => typeof k === "string" && (DELETE_ALL_KINDS as readonly string[]).includes(k);

export const deleteAllSpec = (kind: DeleteAllKind) => SPECS[kind];

export async function previewDeleteAllIn(tx: Tx, kind: DeleteAllKind): Promise<DeleteAllPreview> {
  const spec = SPECS[kind];
  const { deletes, keeps } = await spec.preview(tx);
  return { title: spec.title, deletes, keeps, effects: spec.effects };
}

export async function runDeleteAllIn(tx: Tx, kind: DeleteAllKind) {
  const spec = SPECS[kind];
  for (const key of [...spec.locks].sort()) await lockMaster(tx, key);
  return spec.run(tx);
}
