import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import { db } from "./db";
import { bay, garagePartBrand, garagePartCategory, garageService, garageSetting, role, taxRate } from "@bms-carvolf/database/schema";
import { inGarage } from "@bms-carvolf/database/scope";
import { byRoleOrder } from "@bms-carvolf/config/role-templates";
import { isOffered } from "../features/services/scope";
import { CONSOLE_CACHE_LIFE, GARAGE_CACHE_LIFE, garageCacheTags } from "./cache-tags";

/*
 * Cached reads of garage reference data (docs/architecture/garage-backup-and-caching.md → Part 1).
 *
 * Rules, for every function here:
 * - Arguments are primitives only, and the first is always the garage id, so it is part of every
 *   cache key and every tag. The caller has already passed requireModule/assertCan and checked any
 *   branch id against ctx.branches; the garage filter below still keeps a foreign id harmless.
 * - Never called with a transaction and never from a write path: writes (allocateNumber, settings
 *   saves, estimates) read through their own `tx`, uncached.
 * - Each table's writers clear the matching tag (updateGarageTags / expireGarageTags);
 *   tests/guardrails/cache-invalidation.test.ts checks that.
 */

/**
 * A garage_setting value edited in this app (documents, alerts), or null when it has none.
 * Workflow, numbering and inventory are left out: CarVolf changes them from the console
 * deployment, which can't clear this app's cache, so they are always read fresh.
 */
export async function cachedSettingValue(garageId: string, key: "documents" | "alerts"): Promise<unknown> {
  "use cache";
  cacheLife(GARAGE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "settings"));
  const [row] = await db
    .select({ value: garageSetting.value })
    .from(garageSetting)
    .where(and(eq(garageSetting.garageId, garageId), eq(garageSetting.key, key)));
  return row?.value ?? null;
}

/** The garage's tax rates (Settings → Tax Rates). */
export async function cachedTaxRates(garageId: string) {
  "use cache";
  cacheLife(GARAGE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "tax"));
  return db
    .select({ id: taxRate.id, category: taxRate.category, hsnSac: taxRate.hsnSac, rate: taxRate.rate, isDefault: taxRate.isDefault })
    .from(taxRate)
    .where(inGarage(taxRate, garageId))
    .orderBy(asc(taxRate.category));
}

/**
 * The service catalogue a branch sees (garage-wide services plus the branch's own), active and
 * inactive, by category then name. Deleted services and the copies CarVolf used to give garages
 * come back as inactive: no picker offers them, but an open estimate or draft invoice that uses one
 * still finds its name.
 *
 * Short life: garages also edit services from the phone app, through CarVolf-API, a separate
 * deployment that can't clear this cache. A new price must reach the web's pickers by expiry.
 */
export async function cachedServiceCatalogue(garageId: string, branchId: string) {
  "use cache";
  cacheLife(CONSOLE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "services"));
  return db
    .select({
      id: garageService.id,
      name: garageService.name,
      category: garageService.category,
      sacCode: garageService.sacCode,
      price: garageService.price,
      sizePrices: garageService.sizePrices,
      priceIncludesTax: garageService.priceIncludesTax,
      minutes: garageService.minutes,
      taxRate: garageService.taxRate,
      isActive: isOffered,
    })
    .from(garageService)
    .where(and(eq(garageService.garageId, garageId), or(isNull(garageService.branchId), eq(garageService.branchId, branchId))))
    .orderBy(asc(garageService.category), asc(garageService.name));
}

/** Every bay at a branch, active or not, in display order. */
export async function cachedBays(garageId: string, branchId: string) {
  "use cache";
  cacheLife(GARAGE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "bays"));
  return db
    .select({ id: bay.id, name: bay.name, type: bay.type, isActive: bay.isActive, sortOrder: bay.sortOrder })
    .from(bay)
    .where(inGarage(bay, garageId, eq(bay.branchId, branchId)))
    .orderBy(asc(bay.sortOrder), asc(bay.name));
}

/** The garage's roles with their permissions, system roles first in template order (staff add/edit sheet). */
export async function cachedRoles(garageId: string) {
  "use cache";
  cacheLife(GARAGE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "roles"));
  const rows = await db
    .select({ id: role.id, key: role.key, name: role.name, isSystem: role.isSystem, permissions: role.permissions })
    .from(role)
    .where(inGarage(role, garageId))
    .orderBy(desc(role.isSystem), asc(role.name));
  return rows.sort(byRoleOrder);
}

/** The garage's own part categories and brands (merged with the shared lists by the caller). */
export async function cachedOwnPartCatalog(garageId: string) {
  "use cache";
  cacheLife(CONSOLE_CACHE_LIFE);
  cacheTag(...garageCacheTags(garageId, "part-catalog"));
  const [categories, brands] = await Promise.all([
    db
      .select({ id: garagePartCategory.id, name: garagePartCategory.name, hsnCode: garagePartCategory.hsnCode, taxRate: garagePartCategory.defaultTaxRate })
      .from(garagePartCategory)
      .where(inGarage(garagePartCategory, garageId)),
    db.select({ id: garagePartBrand.id, name: garagePartBrand.name }).from(garagePartBrand).where(inGarage(garagePartBrand, garageId)),
  ]);
  return { categories, brands };
}
