import "server-only";
import { and, count, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "../../server/db";
import {
  city,
  facilityMaster,
  garageService,
  garageSetting,
  inventoryMaster,
  part,
  partBrandMaster,
  partCategoryMaster,
  role,
  serviceMaster,
  state,
  taxRate,
  vehicleMake,
  vehicleModel,
  vehicleVariant,
} from "@bms-carvolf/database/schema";
import { sanitizePermissions } from "@bms-carvolf/authorization/access";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import type { DbOrTx } from "../../server/db/types";
import { paymentMethods, taxDefaults } from "../platform/console-settings/store";
import type { TaxDefault } from "../platform/console-settings/schemas";
import { normalizePermissions, removedRights } from "../staff/rules";
import { SETTING_KEYS } from "./settings-store";

/*
 * Settings → Sync With CarVolf: everything CarVolf shares with a garage and how it gets there.
 *
 * - Copied when imported or at onboarding, then the garage's own: parts (Inventory Master), default
 *   roles, default tax rates. The garage can pull in what it is missing; its own copies are never
 *   overwritten.
 * - Kept in step by CarVolf: services (garage_service, synced from the console on every change).
 * - Read live: vehicle makes, models and variants; part categories and brands; states and cities;
 *   facilities; payment methods; document terms and alerts while the garage has none of its own.
 */

/** CarVolf parts this garage could still import: active, not linked, part number not taken. */
export function importableMasterParts(garageId: string) {
  return and(
    eq(inventoryMaster.isActive, true),
    sql`not exists (select 1 from ${part} p where p.garage_id = ${garageId} and p.deleted_at is null and (p.inventory_master_id = "inventory_master"."id" or upper(p.part_number) = upper("inventory_master"."part_number")))`,
  );
}

/** Default roles the garage doesn't have (by key), in template order. */
export function missingRoleTemplates(have: readonly string[]) {
  const keys = new Set(have);
  return ROLE_TEMPLATES.filter((t) => !keys.has(t.key));
}

/** CarVolf's default tax rates whose category the garage has no rate for (case ignored). */
export function missingTaxDefaults(defaults: readonly TaxDefault[], haveCategories: readonly string[]) {
  const have = new Set(haveCategories.map((c) => c.trim().toLowerCase()));
  return defaults.filter((d) => !have.has(d.category.trim().toLowerCase()));
}

const n = (rows: { n: number }[]) => rows[0]?.n ?? 0;

export type CarVolfSync = Awaited<ReturnType<typeof carVolfSync>>;

/** Counts and status for the Sync With CarVolf tab. The caller has passed requireModule("settings"). */
export async function carVolfSync(garageId: string, conn: DbOrTx = db) {
  const [
    partsOffered,
    partsLinked,
    partsNew,
    servicesOffered,
    servicesActive,
    makes,
    models,
    variants,
    categories,
    brands,
    states,
    cities,
    facilities,
    methods,
    roles,
    rates,
    defaults,
    ownSettings,
  ] = await Promise.all([
    conn.select({ n: count() }).from(inventoryMaster).where(eq(inventoryMaster.isActive, true)),
    conn.select({ n: count() }).from(part).where(and(eq(part.garageId, garageId), isNull(part.deletedAt), isNotNull(part.inventoryMasterId))),
    conn.select({ n: count() }).from(inventoryMaster).where(importableMasterParts(garageId)),
    conn.select({ n: count() }).from(serviceMaster).where(eq(serviceMaster.status, "active")),
    conn
      .select({ n: count() })
      .from(garageService)
      .where(and(eq(garageService.garageId, garageId), isNotNull(garageService.serviceMasterId), eq(garageService.isActive, true))),
    conn.select({ n: count() }).from(vehicleMake).where(ne(vehicleMake.status, "inactive")),
    conn.select({ n: count() }).from(vehicleModel).where(ne(vehicleModel.status, "inactive")),
    conn.select({ n: count() }).from(vehicleVariant).where(ne(vehicleVariant.status, "inactive")),
    conn.select({ n: count() }).from(partCategoryMaster),
    conn.select({ n: count() }).from(partBrandMaster),
    conn.select({ n: count() }).from(state),
    conn.select({ n: count() }).from(city),
    conn.select({ n: count() }).from(facilityMaster),
    paymentMethods(conn),
    conn.select({ key: role.key, isSystem: role.isSystem, permissions: role.permissions }).from(role).where(eq(role.garageId, garageId)),
    conn.select({ category: taxRate.category }).from(taxRate).where(eq(taxRate.garageId, garageId)),
    taxDefaults(conn),
    conn
      .select({ key: garageSetting.key })
      .from(garageSetting)
      .where(and(eq(garageSetting.garageId, garageId), inArray(garageSetting.key, [SETTING_KEYS.documents, SETTING_KEYS.alerts]))),
  ]);

  const byKey = new Map(roles.map((r) => [r.key, r]));
  const roleRows = ROLE_TEMPLATES.map((t) => {
    const r = byKey.get(t.key);
    const mine = r ? normalizePermissions(sanitizePermissions(r.permissions)) : null;
    const tpl = normalizePermissions(sanitizePermissions(t.permissions));
    // Changed: the garage's copy differs from the template either way.
    const changed = Boolean(mine && r?.isSystem && (removedRights(tpl, mine).length > 0 || removedRights(mine, tpl).length > 0));
    return { key: t.key, name: t.name, present: Boolean(r), changed };
  });
  const missingRates = missingTaxDefaults(defaults, rates.map((r) => r.category));
  const own = new Set(ownSettings.map((s) => s.key));

  return {
    parts: { offered: n(partsOffered), inCatalogue: n(partsLinked), toImport: n(partsNew) },
    services: { offered: n(servicesOffered), active: n(servicesActive) },
    vehicles: { makes: n(makes), models: n(models), variants: n(variants) },
    partLists: { categories: n(categories), brands: n(brands) },
    places: { states: n(states), cities: n(cities), facilities: n(facilities), paymentMethods: methods.length },
    roles: { rows: roleRows, missing: roleRows.filter((r) => !r.present).map((r) => r.name), changed: roleRows.filter((r) => r.changed).map((r) => r.name) },
    taxRates: { defaults: defaults.length, missing: missingRates.map((d) => d.category) },
    documents: { own: own.has(SETTING_KEYS.documents) },
    alerts: { own: own.has(SETTING_KEYS.alerts) },
  };
}
