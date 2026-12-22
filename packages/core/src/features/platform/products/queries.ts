import "server-only";
import { and, count, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { db } from "../../../server/db";
import type { DbOrTx } from "../../../server/db/types";
import { garage, garageModuleOverride, garageProduct, garageSubscription, job, plan, planModule, purchaseOrder, user } from "@bms-carvolf/database/schema";
import { enabledModules } from "@bms-carvolf/authorization/access";
import { CURRENT_RELEASE, FEATURE_KEYS, moduleDef } from "@bms-carvolf/config/modules";
import { productDef, productLines, RELEASED_PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;
const CLOSED_JOBS = ["delivered", "rwr", "cancelled"] as const;
const CLOSED_ORDERS = ["received", "cancelled"] as const;

export type ProductLineRow = {
  key: ProductKey;
  label: string;
  on: boolean;
  /** When it was switched on and by whom, if that is stored. */
  since: Date | null;
  by: string | null;
  /** Built screens the line brings that this garage's plan (with Garage Features) includes, and the ones it leaves out. */
  included: string[];
  leftOut: string[];
  /** Unfinished work these screens hold: what switching it off would hide. */
  openWork: string | null;
};

export type GarageProductLines = { garage: { id: string; name: string }; planName: string | null; lines: ProductLineRow[] };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The Product Lines tab: every line CarVolf can switch today, for one garage. Callers check the console area first. */
export async function garageProductLines(garageId: string, conn: DbOrTx = db): Promise<GarageProductLines | null> {
  const [g] = await conn
    .select({ id: garage.id, name: garage.name, planId: plan.id, planName: plan.name })
    .from(garage)
    .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])))
    .leftJoin(plan, eq(plan.id, garageSubscription.planId))
    .where(and(eq(garage.id, garageId), isNull(garage.deletedAt)));
  if (!g) return null;
  // tenant-scope: console support view of one garage
  const [stored, planKeys, overrides, openJobs, [orders]] = await Promise.all([
    conn
      .select({ key: garageProduct.productKey, since: garageProduct.enabledAt, by: user.name })
      .from(garageProduct)
      .leftJoin(user, eq(user.id, garageProduct.updatedBy))
      .where(eq(garageProduct.garageId, garageId)),
    g.planId ? conn.select({ key: planModule.moduleKey }).from(planModule).where(eq(planModule.planId, g.planId)) : Promise.resolve([]),
    conn.select({ moduleKey: garageModuleOverride.moduleKey, enabled: garageModuleOverride.enabled }).from(garageModuleOverride).where(eq(garageModuleOverride.garageId, garageId)),
    conn
      .select({ key: job.productKey, n: count() })
      .from(job)
      .where(and(eq(job.garageId, garageId), notInArray(job.stage, [...CLOSED_JOBS])))
      .groupBy(job.productKey),
    conn.select({ n: count() }).from(purchaseOrder).where(and(eq(purchaseOrder.garageId, garageId), notInArray(purchaseOrder.status, [...CLOSED_ORDERS]))),
  ]);
  const on = productLines(stored.map((r) => r.key));
  return {
    garage: { id: g.id, name: g.name },
    planName: g.planName,
    lines: RELEASED_PRODUCTS.map((key) => {
      const row = stored.find((r) => r.key === key);
      const has = new Set(enabledModules({ planModules: planKeys.map((r) => r.key), overrides, products: [key] }));
      const built = productDef(key).modules.filter((m) => moduleDef(m).release <= CURRENT_RELEASE && !FEATURE_KEYS.includes(m));
      const jobs = openJobs.find((r) => r.key === key)?.n ?? 0;
      const open = [jobs ? plural(jobs, "open job") : null, key === "inventory" && orders?.n ? `${plural(orders.n, "purchase order")} not received` : null].filter(Boolean);
      return {
        key,
        label: productDef(key).label,
        on: on.includes(key),
        since: row?.since ?? null,
        by: row?.by ?? null,
        included: built.filter((m) => has.has(m)).map((m) => moduleDef(m).label),
        leftOut: built.filter((m) => !has.has(m)).map((m) => moduleDef(m).label),
        openWork: open.length ? open.join(", ") : null,
      };
    }),
  };
}
