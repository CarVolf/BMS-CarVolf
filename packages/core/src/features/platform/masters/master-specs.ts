import "server-only";
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  city,
  facilityMaster,
  inventoryMaster,
  inventoryMasterFit,
  partBrandMaster,
  partCategoryMaster,
  serviceCategory,
  serviceMaster,
  serviceMasterPart,
  state,
  vehicleMake,
  vehicleModel,
  vehicleVariant,
} from "@bms-carvolf/database/schema";
import { partNumberPrefix, suggestPartNumber } from "../../inventory/parts/stock-helpers";
import { fromMilli, toMilli } from "../../../lib/quantity";
import type { Tx } from "../../../server/db/types";
import { syncGarageCopies } from "./garage-sync";
import { nameWithModels, vehicleModelLabels } from "../../../server/inventory/model-labels";
import { MASTER_TAGS, UUID_RE, type SaveSpec } from "./server";
import { optionProblem, OPTION_LISTS } from "./vehicle-option-tables";
import {
  categorySchema,
  citySchema,
  facilitySchema,
  inventoryItemSchema,
  makeSchema,
  modelSchema,
  optionCodeFrom,
  partBrandSchema,
  partCategorySchema,
  rupeesInputToPaise,
  serviceSchema,
  stateSchema,
  variantSchema,
  vehicleOptionSchema,
  type VehicleOptionKind,
} from "./schemas";

/*
 * What one master save checks and writes, for each list: the dialog's server action
 * (saveMaster) and an import (import-engine.ts) build the same spec and run it through
 * saveMasterIn, so both follow the same rules. Each takes the schema's parsed output.
 */

type Out<S extends z.ZodType> = z.output<S>;
const notSelf = (col: Parameters<typeof ne>[0], id: string | null) => (id && UUID_RE.test(id) ? ne(col, id) : undefined);

// ---------- Vehicles ----------

export const makeSpec = (id: string | null, v: Out<typeof makeSchema>): SaveSpec => ({
  table: vehicleMake,
  entityType: "vehicle_make",
  noun: "manufacturer",
  id,
  values: v,
  label: v.name,
  tag: MASTER_TAGS.vehicles,
  conflict: async (tx) => {
    const [current] = id && UUID_RE.test(id) ? await tx.select({ segment: vehicleMake.segment }).from(vehicleMake).where(eq(vehicleMake.id, id)) : [];
    const segmentProblem = await optionProblem(tx, "segment", v.segment, current?.segment);
    if (segmentProblem) return { segment: [segmentProblem] };
    const [dup] = await tx
      .select({ id: vehicleMake.id })
      .from(vehicleMake)
      .where(and(sql`lower(${vehicleMake.name}) = lower(${v.name})`, notSelf(vehicleMake.id, id)))
      .limit(1);
    return dup ? { name: [`${v.name} is already in the master.`] } : null;
  },
});

export const modelSpec = (id: string | null, v: Out<typeof modelSchema>): SaveSpec => ({
  table: vehicleModel,
  entityType: "vehicle_model",
  noun: "model",
  id,
  values: v,
  label: v.name,
  tag: MASTER_TAGS.vehicles,
  conflict: async (tx) => {
    const [make] = await tx.select({ id: vehicleMake.id }).from(vehicleMake).where(eq(vehicleMake.id, v.makeId));
    if (!make) return { makeId: ["This manufacturer no longer exists."] };
    const [dup] = await tx
      .select({ id: vehicleModel.id })
      .from(vehicleModel)
      .where(and(eq(vehicleModel.makeId, v.makeId), sql`lower(${vehicleModel.name}) = lower(${v.name})`, notSelf(vehicleModel.id, id)))
      .limit(1);
    return dup ? { name: [`This manufacturer already has a model called ${v.name}.`] } : null;
  },
});

export const variantSpec = (id: string | null, v: Out<typeof variantSchema>): SaveSpec => ({
  table: vehicleVariant,
  entityType: "vehicle_variant",
  noun: "variant",
  id,
  values: v,
  label: v.name,
  tag: MASTER_TAGS.vehicles,
  conflict: async (tx) => {
    const [model] = await tx.select({ id: vehicleModel.id }).from(vehicleModel).where(eq(vehicleModel.id, v.modelId));
    if (!model) return { modelId: ["This model no longer exists."] };
    const [current] =
      id && UUID_RE.test(id) ? await tx.select({ fuel: vehicleVariant.fuel, transmission: vehicleVariant.transmission }).from(vehicleVariant).where(eq(vehicleVariant.id, id)) : [];
    const fuelProblem = await optionProblem(tx, "fuel", v.fuel, current?.fuel);
    const txProblem = await optionProblem(tx, "transmission", v.transmission, current?.transmission);
    if (fuelProblem || txProblem) return { fuel: fuelProblem ? [fuelProblem] : undefined, transmission: txProblem ? [txProblem] : undefined };
    const [dup] = await tx
      .select({ id: vehicleVariant.id })
      .from(vehicleVariant)
      .where(
        and(
          eq(vehicleVariant.modelId, v.modelId),
          sql`lower(${vehicleVariant.name}) = lower(${v.name})`,
          eq(vehicleVariant.fuel, v.fuel),
          eq(vehicleVariant.transmission, v.transmission),
          notSelf(vehicleVariant.id, id),
        ),
      )
      .limit(1);
    return dup ? { name: [`This model already has ${v.name} with the same fuel and transmission.`] } : null;
  },
});

/** Fuel types, transmissions and segments. The code is made from the name on create and never changes. */
export function vehicleOptionSpec(kind: VehicleOptionKind, id: string | null, v: Out<typeof vehicleOptionSchema>): SaveSpec | { fieldErrors: Record<string, string[]> } {
  const { table, entityType, noun } = OPTION_LISTS[kind];
  const code = optionCodeFrom(v.name);
  if (!id && !code) return { fieldErrors: { name: ["Use at least one English letter or digit in the name."] } };
  const self = id && UUID_RE.test(id) ? ne(table.id, id) : undefined;
  return {
    table,
    entityType,
    noun,
    id,
    values: id ? v : { ...v, code, sortOrder: sql`(select coalesce(max(${table.sortOrder}) + 1, 0) from ${table})` },
    audit: id ? undefined : { ...v, code },
    label: v.name,
    tag: MASTER_TAGS.vehicles,
    conflict: async (tx) => {
      const [dup] = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(id ? sql`lower(${table.name}) = lower(${v.name})` : or(sql`lower(${table.name}) = lower(${v.name})`, eq(table.code, code)), self))
        .limit(1);
      return dup ? { name: [`${v.name} is already in the list.`] } : null;
    },
  };
}

// ---------- Locations ----------

export const stateSpec = (id: string | null, v: Out<typeof stateSchema>): SaveSpec => ({
  table: state,
  entityType: "state",
  noun: "state",
  id,
  values: v,
  label: v.name,
  tag: MASTER_TAGS.locations,
  conflict: async (tx) => {
    const others = await tx
      .select({ name: state.name, code: state.code, gstCode: state.gstCode })
      .from(state)
      .where(and(or(sql`lower(${state.name}) = lower(${v.name})`, eq(state.code, v.code), eq(state.gstCode, v.gstCode)), notSelf(state.id, id)));
    const errors: Record<string, string[]> = {};
    for (const o of others) {
      if (o.name.toLowerCase() === v.name.toLowerCase()) errors.name = [`${o.name} is already in the list.`];
      if (o.code === v.code) errors.code = [`${o.name} already uses ${v.code}.`];
      if (o.gstCode === v.gstCode) errors.gstCode = [`${o.name} already uses GST code ${v.gstCode}.`];
    }
    return Object.keys(errors).length ? errors : null;
  },
});

export const citySpec = (id: string | null, v: Out<typeof citySchema>): SaveSpec => ({
  table: city,
  entityType: "city",
  noun: "city",
  id,
  values: v,
  label: v.name,
  tag: MASTER_TAGS.locations,
  conflict: async (tx) => {
    const [st] = await tx.select({ name: state.name }).from(state).where(eq(state.id, v.stateId));
    if (!st) return { stateId: ["This state no longer exists."] };
    const [dup] = await tx
      .select({ id: city.id })
      .from(city)
      .where(and(eq(city.stateId, v.stateId), sql`lower(${city.name}) = lower(${v.name})`, notSelf(city.id, id)))
      .limit(1);
    return dup ? { name: [`${st.name} already has ${v.name}.`] } : null;
  },
});

// ---------- Services ----------

/** `sync` false (an import's preview) leaves garages' copies alone. */
export const serviceCategorySpec = (id: string | null, v: Out<typeof categorySchema>, opts: { sync?: boolean } = {}): SaveSpec => ({
  table: serviceCategory,
  entityType: "service_category",
  noun: "category",
  id,
  // New categories go to the end of the list.
  values: id ? { name: v.name } : { name: v.name, sortOrder: sql`coalesce((select max(${serviceCategory.sortOrder}) + 1 from ${serviceCategory}), 0)` },
  label: v.name,
  audit: { name: v.name },
  // A rename carries into every garage's copy of the category's services (garage-sync.ts).
  children: async (tx, categoryId) => {
    if (!id || opts.sync === false) return null;
    const rows = await tx.select({ id: serviceMaster.id }).from(serviceMaster).where(eq(serviceMaster.categoryId, categoryId));
    const synced = await syncGarageCopies(tx, rows.map((r) => r.id));
    return synced.updated || synced.added ? { garagesUpdated: synced.updated, garagesAdded: synced.added } : null;
  },
  conflict: async (tx) => {
    const [dup] = await tx
      .select({ id: serviceCategory.id })
      .from(serviceCategory)
      .where(and(sql`lower(${serviceCategory.name}) = lower(${v.name})`, notSelf(serviceCategory.id, id)))
      .limit(1);
    return dup ? { name: [`${v.name} already exists.`] } : null;
  },
});

/**
 * `keepParts`: leave the service's part types as they are (an import has no column for them).
 * `sync` false (an import's preview) leaves garages' copies alone.
 */
export function serviceSpec(id: string | null, v: Out<typeof serviceSchema>, opts: { keepParts?: boolean; sync?: boolean } = {}): SaveSpec {
  const values = {
    categoryId: v.categoryId,
    name: v.name,
    description: v.description,
    sacCode: v.sacCode,
    defaultPrice: rupeesInputToPaise(v.price),
    defaultMinutes: Number(v.minutes),
    taxRate: v.taxRate,
    status: v.status,
  };
  return {
    table: serviceMaster,
    entityType: "service_master",
    noun: "service",
    id,
    // A new service goes to the end of its category's drag order.
    values: id ? values : { ...values, sortOrder: sql`(select coalesce(max(${serviceMaster.sortOrder}) + 1, 0) from ${serviceMaster} where ${serviceMaster.categoryId} = ${v.categoryId})` },
    audit: values,
    label: v.name,
    children: async (tx, serviceId) => {
      const parts = opts.keepParts ? null : await replaceServiceParts(tx, serviceId, v.parts);
      if (opts.sync === false) return parts;
      // Every garage's copy follows the master (garage-sync.ts).
      const synced = await syncGarageCopies(tx, [serviceId]);
      const garages = synced.updated || synced.added ? { garagesUpdated: synced.updated, garagesAdded: synced.added } : null;
      return parts || garages ? { ...parts, ...garages } : null;
    },
    conflict: async (tx) => {
      const cats = opts.keepParts ? [] : v.parts.map((p) => p.partCategoryId);
      if (cats.length) {
        const found = await tx.select({ id: partCategoryMaster.id }).from(partCategoryMaster).where(inArray(partCategoryMaster.id, cats));
        if (found.length !== new Set(cats).size) return { parts: ["A part type no longer exists. Choose again."] };
      }
      const [cat] = await tx.select({ id: serviceCategory.id }).from(serviceCategory).where(eq(serviceCategory.id, v.categoryId));
      if (!cat) return { categoryId: ["This category no longer exists."] };
      const [dup] = await tx
        .select({ id: serviceMaster.id })
        .from(serviceMaster)
        .where(and(eq(serviceMaster.categoryId, v.categoryId), sql`lower(${serviceMaster.name}) = lower(${v.name})`, notSelf(serviceMaster.id, id)))
        .limit(1);
      return dup ? { name: [`This category already has ${v.name}.`] } : null;
    },
  };
}

/** Replace a master service's part types; returns the change for the audit entry, or null. */
async function replaceServiceParts(tx: Tx, serviceId: string, parts: { partCategoryId: string; quantity: string }[]) {
  const before = await tx
    .select({ partCategoryId: serviceMasterPart.partCategoryId, quantity: serviceMasterPart.quantity })
    .from(serviceMasterPart)
    .where(eq(serviceMasterPart.serviceId, serviceId))
    .orderBy(asc(serviceMasterPart.sortOrder));
  const key = (rows: { partCategoryId: string; quantity: string }[]) => rows.map((r) => `${r.partCategoryId}:${fromMilli(toMilli(r.quantity))}`).join(",");
  if (key(before) === key(parts)) return null;
  await tx.delete(serviceMasterPart).where(eq(serviceMasterPart.serviceId, serviceId));
  if (parts.length) await tx.insert(serviceMasterPart).values(parts.map((p, i) => ({ serviceId, partCategoryId: p.partCategoryId, quantity: fromMilli(toMilli(p.quantity)), sortOrder: i })));
  return { parts: parts.map((p) => ({ partCategoryId: p.partCategoryId, quantity: p.quantity })) };
}

/** Facility Master. Branches store facility names, so a rename is carried into every branch that lists it. */
export function facilitySpec(id: string | null, v: Out<typeof facilitySchema>): SaveSpec {
  let oldName: string | null = null;
  return {
    table: facilityMaster,
    entityType: "facility_master",
    noun: "facility",
    id,
    values: id ? v : { ...v, sortOrder: sql`(select coalesce(max(${facilityMaster.sortOrder}) + 1, 0) from ${facilityMaster})` },
    audit: v,
    label: v.name,
    conflict: async (tx) => {
      if (id && UUID_RE.test(id)) {
        const [row] = await tx.execute<{ name: string }>(sql`select name from facility_master where id = ${id}`).then((r) => r.rows);
        oldName = row?.name ?? null;
      }
      const [dup] = await tx
        .select({ id: facilityMaster.id })
        .from(facilityMaster)
        .where(and(sql`lower(${facilityMaster.name}) = lower(${v.name})`, notSelf(facilityMaster.id, id)))
        .limit(1);
      return dup ? { name: [`${v.name} is already in the list.`] } : null;
    },
    children: async (tx) => {
      if (!oldName || oldName === v.name) return null;
      const n = await rewriteBranchFacilities(tx, oldName, v.name);
      return n ? { branchesRenamed: n } : null;
    },
  };
}

/** Rewrite one name in every branch's facility list; `to` null removes it. Returns branches changed. */
export async function rewriteBranchFacilities(tx: Tx, from: string, to: string | null): Promise<number> {
  // tenant-scope: console change to every garage's branch facility list, by facility name.
  const res = await tx.execute(sql`
    update branch set details = jsonb_set(details, '{facilities}', coalesce((
      select jsonb_agg(${to === null ? sql`f` : sql`case when f = ${from} then ${to} else f end`})
      from jsonb_array_elements_text(details->'facilities') f
      ${to === null ? sql`where f <> ${from}` : sql``}
    ), '[]'::jsonb))
    where coalesce(details->'facilities', '[]'::jsonb) ? ${from}`);
  return res.rowCount ?? 0;
}

// ---------- Parts ----------

export const partCategorySpec = (id: string | null, v: Out<typeof partCategorySchema>): SaveSpec => ({
  table: partCategoryMaster,
  entityType: "part_category_master",
  noun: "part category",
  id,
  values: v,
  label: v.name,
  conflict: async (tx) => {
    const [dup] = await tx
      .select({ id: partCategoryMaster.id })
      .from(partCategoryMaster)
      .where(and(sql`lower(${partCategoryMaster.name}) = lower(${v.name})`, notSelf(partCategoryMaster.id, id)))
      .limit(1);
    return dup ? { name: [`${v.name} already exists.`] } : null;
  },
});

export const partBrandSpec = (id: string | null, v: Out<typeof partBrandSchema>): SaveSpec => ({
  table: partBrandMaster,
  entityType: "part_brand_master",
  noun: "brand",
  id,
  values: v,
  label: v.name,
  conflict: async (tx) => {
    const [dup] = await tx
      .select({ id: partBrandMaster.id })
      .from(partBrandMaster)
      .where(and(sql`lower(${partBrandMaster.name}) = lower(${v.name})`, notSelf(partBrandMaster.id, id)))
      .limit(1);
    return dup ? { name: [`${v.name} already exists.`] } : null;
  },
});

// ---------- Inventory Master ----------

/**
 * An Inventory Master item and the models it fits. A blank part number keeps the item's own
 * number, or on a new item takes the next CV-<category prefix>-NNN (read in `tx`, so items
 * added earlier in the same import count). An import passes `labels`, so the models are read
 * once and not for every row; otherwise they are read in `tx`.
 */
export async function inventorySpec(
  tx: Tx,
  id: string | null,
  input: Out<typeof inventoryItemSchema>,
  labels?: ReadonlyMap<string, string>,
): Promise<SaveSpec & { partNumber: string; generated: boolean }> {
  const { modelIds, ...v } = input;
  const generated = !v.partNumber;
  if (generated) {
    if (id && UUID_RE.test(id)) {
      // A cleared number keeps the one the item has: garages' copies carry it.
      const [cur] = await tx.select({ n: inventoryMaster.partNumber }).from(inventoryMaster).where(eq(inventoryMaster.id, id));
      v.partNumber = cur?.n ?? "";
    }
    if (!v.partNumber) v.partNumber = await nextMasterNumber(tx, v.categoryId);
  }
  const fits = v.isUniversal ? [] : [...new Set(modelIds)].sort();
  // "Oil Filter - (Volkswagen Polo, Volkswagen Vento)": the name carries the models it fits.
  v.name = nameWithModels(v.name, v.isUniversal, fits, labels ?? (await vehicleModelLabels(tx)));
  return {
    partNumber: v.partNumber,
    generated,
    table: inventoryMaster,
    entityType: "inventory_master",
    noun: "item",
    id,
    values: v,
    label: `${v.name} (${v.partNumber})`,
    conflict: async (t) => {
      const [dup] = await t
        .select({ id: inventoryMaster.id })
        .from(inventoryMaster)
        .where(and(sql`upper(${inventoryMaster.partNumber}) = ${v.partNumber}`, notSelf(inventoryMaster.id, id)))
        .limit(1);
      if (!dup) return null;
      return { partNumber: [generated ? `Another item just took ${v.partNumber}. Save again for the next number.` : `${v.partNumber} is already in the Inventory Master.`] };
    },
    children: async (t, itemId) => {
      const before = (await t.select({ m: inventoryMasterFit.vehicleModelId }).from(inventoryMasterFit).where(eq(inventoryMasterFit.itemId, itemId))).map((r) => r.m).sort();
      if (JSON.stringify(before) === JSON.stringify(fits)) return null;
      await t.delete(inventoryMasterFit).where(eq(inventoryMasterFit.itemId, itemId));
      if (fits.length) await t.insert(inventoryMasterFit).values(fits.map((vehicleModelId) => ({ itemId, vehicleModelId })));
      return { modelIds: fits };
    },
  };
}

/** Next CV-<category prefix>-NNN number (CV-FIL-004; CV-PRT-001 without a category). */
async function nextMasterNumber(tx: Tx, categoryId: string | null) {
  const [cat] = categoryId ? await tx.select({ name: partCategoryMaster.name }).from(partCategoryMaster).where(eq(partCategoryMaster.id, categoryId)) : [];
  const prefix = `CV-${partNumberPrefix(cat?.name)}`;
  const rows = await tx
    .select({ n: inventoryMaster.partNumber })
    .from(inventoryMaster)
    .where(sql`${inventoryMaster.partNumber} ilike ${`${prefix}-%`}`);
  return suggestPartNumber(prefix, rows.map((r) => r.n));
}
