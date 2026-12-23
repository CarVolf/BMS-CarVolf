import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/server/db";
import { branch, city, garage, garageModuleOverride, garageProduct, garageSubscription, plan, planModule, user } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "@/server/db/types";
import { enabledModules } from "@bms-carvolf/authorization/access";
import { ALWAYS_ON, MODULES, isModuleKey, type ModuleKey } from "@bms-carvolf/config/modules";
import { moduleInLines, moduleReleased, ownersOf, productDef, productLines, RELEASED_PRODUCTS } from "@bms-carvolf/config/products";
import { openingCounts } from "@bms-carvolf/core/features/inventory/stock-counts/opening";
import type { OpeningCount } from "@bms-carvolf/core/features/inventory/stock-counts/opening-note";
import type { FeatureRow } from "./schemas";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

export type GarageFeatures = {
  garage: { id: string; name: string; code: string; status: string };
  plan: { id: string; name: string } | null;
  rows: FeatureRow[];
  enabled: ModuleKey[];
  /** Track Inventory (set by a Super Admin): whether the garage counts stock. */
  trackQuantity: boolean;
  /** Opening counts turning it on would use, while it is off. */
  opening: OpeningCount[];
};

/** One garage: plan default, override and effective state for every module. */
export async function garageFeatures(garageId: string, conn: DbOrTx = db): Promise<GarageFeatures | null> {
  const [g] = await conn
    .select({ id: garage.id, name: garage.name, code: garage.code, status: garage.status, planId: plan.id, planName: plan.name })
    .from(garage)
    .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])))
    .leftJoin(plan, eq(plan.id, garageSubscription.planId))
    .where(and(eq(garage.id, garageId), isNull(garage.deletedAt)));
  if (!g) return null;
  const [planKeys, overrides, products, inventory, opening] = await Promise.all([
    g.planId ? conn.select({ key: planModule.moduleKey }).from(planModule).where(eq(planModule.planId, g.planId)) : Promise.resolve([]),
    conn
      .select({
        moduleKey: garageModuleOverride.moduleKey,
        enabled: garageModuleOverride.enabled,
        reason: garageModuleOverride.reason,
        updatedAt: garageModuleOverride.updatedAt,
        updatedBy: user.name,
      })
      .from(garageModuleOverride)
      .leftJoin(user, eq(user.id, garageModuleOverride.updatedBy))
      .where(eq(garageModuleOverride.garageId, garageId)),
    conn.select({ key: garageProduct.productKey }).from(garageProduct).where(eq(garageProduct.garageId, garageId)),
    getInventorySettings(garageId, conn),
    openingCounts(conn, garageId),
  ]);
  const planSet = new Set(planKeys.map((r) => r.key));
  const enabled = enabledModules({ planModules: [...planSet], overrides, products: products.map((r) => r.key) });
  const enabledSet = new Set(enabled);
  const lines = productLines(products.map((r) => r.key));
  /** The released lines that would bring a module this garage's lines don't. */
  const lineOff = (key: ModuleKey) =>
    moduleInLines(key, lines) ? null : ownersOf(key).filter((p) => RELEASED_PRODUCTS.includes(p)).map((p) => productDef(p).label).join(" or ");
  const byKey = new Map(overrides.filter((o) => isModuleKey(o.moduleKey)).map((o) => [o.moduleKey, o]));
  const rows: FeatureRow[] = MODULES.filter((m) => moduleReleased(m.key)).map((m) => {
    const alwaysOn = "alwaysOn" in m && Boolean(m.alwaysOn);
    const o = byKey.get(m.key);
    return {
      key: m.key,
      label: m.label,
      release: m.release,
      alwaysOn,
      planDefault: alwaysOn || planSet.has(m.key),
      override: o && !alwaysOn ? { enabled: o.enabled, reason: o.reason, updatedBy: o.updatedBy, updatedAt: o.updatedAt } : null,
      effective: enabledSet.has(m.key),
      lineOff: lineOff(m.key),
    };
  });
  return { garage: { id: g.id, name: g.name, code: g.code, status: g.status }, plan: g.planId ? { id: g.planId, name: g.planName! } : null, rows, enabled, trackQuantity: inventory.trackQuantity, opening };
}

// ---------- The matrix behind the page: every garage's effective features ----------

/** Modules CarVolf can switch per garage (always-on ones can't be). */
export const TOGGLEABLE: ModuleKey[] = MODULES.filter((m) => !(ALWAYS_ON as string[]).includes(m.key) && moduleReleased(m.key)).map((m) => m.key);

export type MatrixGarage = {
  id: string;
  name: string;
  code: string;
  status: string;
  city: string | null;
  planName: string | null;
  /** Switchable modules on for this garage, of TOGGLEABLE.length. */
  on: number;
};

export type FeatureMatrix = {
  garages: MatrixGarage[];
  /** Per module: garages it's on for, and garages with an override on it. */
  modules: Record<string, { on: number; overridden: number }>;
};

export async function featureMatrix(conn: DbOrTx = db): Promise<FeatureMatrix> {
  // tenant-scope: console reads every garage's plan, overrides and product lines
  const [rows, planRows, overrideRows, productRows] = await Promise.all([
    conn
      .select({ id: garage.id, name: garage.name, code: garage.code, status: garage.status, planId: plan.id, planName: plan.name, city: city.name })
      .from(garage)
      .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])))
      .leftJoin(plan, eq(plan.id, garageSubscription.planId))
      .leftJoin(branch, and(eq(branch.garageId, garage.id), eq(branch.isPrimary, true), isNull(branch.deletedAt)))
      .leftJoin(city, eq(city.id, branch.cityId))
      .where(isNull(garage.deletedAt))
      .orderBy(asc(garage.name)),
    conn.select({ planId: planModule.planId, key: planModule.moduleKey }).from(planModule),
    // tenant-scope: console reads every garage's overrides
    conn.select({ garageId: garageModuleOverride.garageId, moduleKey: garageModuleOverride.moduleKey, enabled: garageModuleOverride.enabled }).from(garageModuleOverride),
    // tenant-scope: console reads every garage's product lines
    conn.select({ garageId: garageProduct.garageId, key: garageProduct.productKey }).from(garageProduct),
  ]);
  const byPlan = new Map<string, string[]>();
  for (const r of planRows) byPlan.set(r.planId, [...(byPlan.get(r.planId) ?? []), r.key]);
  const byGarage = new Map<string, { moduleKey: string; enabled: boolean }[]>();
  for (const o of overrideRows) byGarage.set(o.garageId, [...(byGarage.get(o.garageId) ?? []), o]);

  const linesOf = new Map<string, string[]>();
  for (const p of productRows) linesOf.set(p.garageId, [...(linesOf.get(p.garageId) ?? []), p.key]);

  const modules: FeatureMatrix["modules"] = Object.fromEntries(TOGGLEABLE.map((k) => [k, { on: 0, overridden: 0 }]));
  const seen = new Set<string>();
  const garages: MatrixGarage[] = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue; // one row per garage even with two primary branches
    seen.add(r.id);
    const overrides = byGarage.get(r.id) ?? [];
    const enabled = new Set(enabledModules({ planModules: r.planId ? (byPlan.get(r.planId) ?? []) : [], overrides, products: linesOf.get(r.id) ?? [] }));
    let on = 0;
    for (const k of TOGGLEABLE) {
      if (enabled.has(k)) {
        on++;
        modules[k]!.on++;
      }
    }
    for (const o of overrides) if (modules[o.moduleKey]) modules[o.moduleKey]!.overridden++;
    garages.push({ id: r.id, name: r.name, code: r.code, status: r.status, city: r.city, planName: r.planName, on });
  }
  return { garages, modules };
}
