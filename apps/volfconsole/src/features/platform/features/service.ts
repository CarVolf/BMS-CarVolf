import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { garage, garageModuleOverride, garageSubscription, planModule } from "@bms-carvolf/database/schema";
import type { Tx } from "@/server/db/types";
import { logPlatformActivity } from "@/server/platform-audit";
import type { PlatformContext } from "@/server/auth/session";
import { moduleDef, type ModuleKey } from "@bms-carvolf/config/modules";
import { applyStockTracking, stockTrackingDetail } from "@bms-carvolf/core/features/settings/stock-tracking";
import { StockCountError } from "@bms-carvolf/core/features/inventory/stock-counts/service";
import type { AppliedOpening } from "@bms-carvolf/core/features/inventory/stock-counts/opening";

/*
 * Per-garage module overrides. Each change locks the garage row so two admins editing the same
 * garage apply in order, and writes the garage's activity trail in the same transaction.
 * Sessions cache access for up to 60 s, so a change reaches signed-in staff on their next
 * request after that.
 */

export type PlatformActor = Pick<PlatformContext, "user" | "platform">;

export class FeatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeatureError";
  }
}

export type ModuleTarget = "on" | "off" | "plan";

/**
 * Switch modules for one garage or every garage, in one transaction. The result is the asked-for
 * state with as few overrides as possible: where a garage's plan already gives that state the
 * override is removed (it follows the plan), otherwise an override is written. "plan" removes
 * the overrides. One activity entry per garage that changed.
 */
export async function applyModuleState(
  tx: Tx,
  actor: PlatformActor,
  input: { garageIds: string[] | "all"; moduleKeys: ModuleKey[]; target: ModuleTarget; reason: string | null },
): Promise<{ garages: number; changes: number }> {
  // tenant-scope: console change over chosen garages; each garage row is locked first
  const garages = await tx
    .select({ id: garage.id, name: garage.name })
    .from(garage)
    .where(and(isNull(garage.deletedAt), input.garageIds === "all" ? undefined : inArray(garage.id, input.garageIds.length ? input.garageIds : ["00000000-0000-0000-0000-000000000000"])))
    .orderBy(asc(garage.id))
    .for("update");
  if (garages.length === 0) throw new FeatureError(input.garageIds === "all" ? "There are no garages yet." : "This garage no longer exists.");
  const ids = garages.map((g) => g.id);
  const [subs, overrides] = await Promise.all([
    tx
      .select({ garageId: garageSubscription.garageId, planId: garageSubscription.planId })
      .from(garageSubscription)
      .where(and(inArray(garageSubscription.garageId, ids), inArray(garageSubscription.status, ["trialing", "active", "past_due"]))),
    tx
      .select({ garageId: garageModuleOverride.garageId, moduleKey: garageModuleOverride.moduleKey, enabled: garageModuleOverride.enabled })
      .from(garageModuleOverride)
      .where(and(inArray(garageModuleOverride.garageId, ids), inArray(garageModuleOverride.moduleKey, input.moduleKeys))),
  ]);
  const planIds = [...new Set(subs.map((s) => s.planId))];
  const planRows = planIds.length ? await tx.select({ planId: planModule.planId, key: planModule.moduleKey }).from(planModule).where(inArray(planModule.planId, planIds)) : [];
  const planOf = new Map(subs.map((s) => [s.garageId, s.planId]));
  const inPlan = new Set(planRows.map((r) => `${r.planId}|${r.key}`));
  const current = new Map(overrides.map((o) => [`${o.garageId}|${o.moduleKey}`, o.enabled]));

  const toDelete: { garageId: string; moduleKey: ModuleKey }[] = [];
  const toUpsert: { garageId: string; moduleKey: ModuleKey; enabled: boolean }[] = [];
  for (const g of garages) {
    const planId = planOf.get(g.id);
    for (const key of input.moduleKeys) {
      const has = current.get(`${g.id}|${key}`);
      const planOn = planId ? inPlan.has(`${planId}|${key}`) : false;
      if (input.target === "plan" || planOn === (input.target === "on")) {
        if (has !== undefined) toDelete.push({ garageId: g.id, moduleKey: key });
      } else if (has !== (input.target === "on")) {
        toUpsert.push({ garageId: g.id, moduleKey: key, enabled: input.target === "on" });
      }
    }
  }

  for (const key of input.moduleKeys) {
    const gs = toDelete.filter((d) => d.moduleKey === key).map((d) => d.garageId);
    if (gs.length) await tx.delete(garageModuleOverride).where(and(eq(garageModuleOverride.moduleKey, key), inArray(garageModuleOverride.garageId, gs)));
  }
  const now = new Date();
  if (toUpsert.length) {
    await tx
      .insert(garageModuleOverride)
      .values(toUpsert.map((u) => ({ ...u, reason: input.reason, updatedBy: actor.user.id, updatedAt: now })))
      .onConflictDoUpdate({
        target: [garageModuleOverride.garageId, garageModuleOverride.moduleKey],
        set: { enabled: sql`excluded.enabled`, reason: input.reason, updatedBy: actor.user.id, updatedAt: now },
      });
  }

  const changed = new Map<string, ModuleKey[]>();
  for (const c of [...toDelete, ...toUpsert]) changed.set(c.garageId, [...(changed.get(c.garageId) ?? []), c.moduleKey]);
  const verb = input.target === "plan" ? "reset to the plan default" : `turned ${input.target}`;
  for (const g of garages) {
    const keys = changed.get(g.id);
    if (!keys) continue;
    const labels = keys.map((k) => moduleDef(k).label).join(", ");
    await logPlatformActivity(tx, actor as PlatformContext, g.id, {
      action: "update",
      entityType: "garage_module_override",
      entityId: g.id,
      summary: `CarVolf ${verb} ${labels} for ${g.name}${input.reason ? `: ${input.reason}` : ""}`,
      after: { modules: keys, target: input.target, reason: input.reason },
    });
  }
  return { garages: changed.size, changes: toDelete.length + toUpsert.length };
}

/**
 * Stock quantity tracking for one garage (Track Inventory, set by a CarVolf Super Admin). Locks
 * the garage row like the module switches, re-syncs open job cards through the garage's own
 * service and writes the garage's activity trail. The garage app reads this setting fresh, so
 * the change applies on staff's next request.
 */
export async function setGarageStockTracking(
  tx: Tx,
  actor: PlatformActor,
  input: { garageId: string; trackQuantity: boolean; reason: string },
): Promise<{ changed: boolean; cards: number; opening: AppliedOpening[] }> {
  const [g] = await tx
    .select({ id: garage.id, name: garage.name })
    .from(garage)
    .where(and(eq(garage.id, input.garageId), isNull(garage.deletedAt)))
    .for("update");
  if (!g) throw new FeatureError("This garage no longer exists.");
  const r = await applyStockTracking(tx, { garageId: g.id, userId: actor.user.id }, input.trackQuantity).catch((err: unknown) => {
    // An opening count still being entered: the message names it.
    if (err instanceof StockCountError) throw new FeatureError(err.message);
    throw err;
  });
  if (!r.changed) return { changed: false, cards: 0, opening: [] };
  await logPlatformActivity(tx, actor as PlatformContext, g.id, {
    action: "update",
    entityType: "garage_setting",
    entityId: "inventory",
    summary: `CarVolf turned ${input.trackQuantity ? "on" : "off"} stock quantity tracking for ${g.name}${stockTrackingDetail(r)}: ${input.reason}`,
    before: r.before,
    after: { trackQuantity: input.trackQuantity, reason: input.reason, opening: r.opening },
  });
  return { changed: true, cards: r.cards, opening: r.opening };
}
