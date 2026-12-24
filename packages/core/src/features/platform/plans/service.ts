import "server-only";
import { and, asc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { addon, garage, garageAddon, garageChangeRequest, garageModuleOverride, garageSubscription, plan, planAddon, planModule } from "@bms-carvolf/database/schema";
import type { DbOrTx, Tx } from "../../../server/db/types";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { PlatformContext } from "../../../server/auth/session";
import { moduleDef, type ModuleKey } from "@bms-carvolf/config/modules";
import { CYCLE_LABELS, offersCycle, planCycles, type BillingCycle } from "../../subscription/rules";
import { followPlanCycle, PLAN_REQUEST } from "../subscriptions";
import { normalisePlanModules, normalisePlanCycle, type PlanValues } from "./schemas";

/*
 * Plan catalogue, plan access and add-on writes. Callers check `assertPlatform("plans",
 * { superAdmin: true })` first; every function runs in the caller's transaction and writes the
 * platform activity log. plan_module changes reach signed-in staff on their next request after
 * the 60 s private session cache.
 */

export type PlatformActor = Pick<PlatformContext, "user" | "platform">;
const audit = (tx: Tx, actor: PlatformActor, entry: Parameters<typeof logPlatformActivity>[3]) => logPlatformActivity(tx, actor as PlatformContext, null, entry);

export class PlanError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "PlanError";
  }
}

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

export type AccessImpact = { moduleKey: ModuleKey; label: string; garages: { id: string; name: string }[] }[];

/** Thrown when removing modules would take them away from garages and the admin hasn't confirmed. */
export class PlanAccessImpactError extends Error {
  constructor(readonly impact: AccessImpact) {
    super("Some garages on this plan would lose modules. Confirm to save.");
    this.name = "PlanAccessImpactError";
  }
}

async function codeTaken(tx: Tx, table: typeof plan | typeof addon, code: string, exceptId?: string) {
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.code, code), exceptId ? ne(table.id, exceptId) : undefined));
  return Boolean(row);
}

const cycleNames = (cycles: readonly BillingCycle[]) => cycles.map((c) => CYCLE_LABELS[c].toLowerCase()).join(" or ");

/** Thrown when a new billing cycle would move garages on the plan and the admin hasn't confirmed. */
export class PlanCycleImpactError extends Error {
  constructor(
    readonly garages: string[],
    dropped: readonly BillingCycle[],
    next: BillingCycle,
  ) {
    super(`${garages.length} ${garages.length === 1 ? "garage" : "garages"} on this plan will move from ${cycleNames(dropped)} to ${cycleNames([next])} billing. Confirm to save.`);
    this.name = "PlanCycleImpactError";
  }
}

/** Refuses to stop selling a cycle garages have asked for: what they asked for (or paid) is theirs to change. */
async function checkWaitingRequests(tx: Tx, planId: string, dropped: readonly BillingCycle[]) {
  // tenant-scope: console checks every garage's waiting requests for this plan
  const waiting = await tx
    .select({ id: garageChangeRequest.id })
    .from(garageChangeRequest)
    .where(
      and(
        eq(garageChangeRequest.entityType, PLAN_REQUEST.entityType),
        eq(garageChangeRequest.field, PLAN_REQUEST.field),
        eq(garageChangeRequest.status, "pending"),
        sql`${garageChangeRequest.requestedValue}->>'planId' = ${planId}`,
        inArray(sql<string>`${garageChangeRequest.requestedValue}->>'cycle'`, [...dropped]),
      ),
    );
  if (waiting.length) throw new PlanError(`${waiting.length} ${waiting.length === 1 ? "garage has" : "garages have"} asked for this plan with ${cycleNames(dropped)} billing. Approve or reject ${waiting.length === 1 ? "the request" : "the requests"} first.`, "billingCycle");
}

/** Garages live on this plan that pay by one of these cycles. */
async function garagesOnCycles(tx: Tx, planId: string, cycles: readonly BillingCycle[]) {
  // tenant-scope: console reads every garage on this plan
  return tx
    .select({ id: garage.id, name: garage.name })
    .from(garageSubscription)
    .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
    .where(and(eq(garageSubscription.planId, planId), inArray(garageSubscription.cycle, [...cycles]), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]), isNull(garage.deletedAt)))
    .orderBy(asc(garage.name), asc(garage.id));
}

export async function createPlan(tx: Tx, actor: PlatformActor, input: PlanValues) {
  const v = normalisePlanCycle(input);
  if (!v.billingCycle) throw new PlanError("Choose a billing cycle.", "billingCycle");
  if (await codeTaken(tx, plan, v.code)) throw new PlanError("Another plan uses this code.", "code");
  const [row] = await tx.insert(plan).values(v).returning({ id: plan.id });
  // Always-on modules are recorded so the matrix and the garage side agree from day one.
  await tx.insert(planModule).values(normalisePlanModules([]).map((moduleKey) => ({ planId: row!.id, moduleKey })));
  // A new plan offers every active add-on until the form says otherwise.
  const addons = await tx.select({ id: addon.id }).from(addon).where(eq(addon.isActive, true));
  if (addons.length) await tx.insert(planAddon).values(addons.map((a) => ({ planId: row!.id, addonId: a.id })));
  await audit(tx, actor, { action: "create", entityType: "plan", entityId: row!.id, summary: `Created plan ${v.name} (${v.code})`, after: v });
  return row!.id;
}

/**
 * Save a plan. Garages paying by a cycle it's no longer sold on move to its new cycle in the same
 * transaction, once the admin confirms (`moveGarages`). Returns how many moved.
 */
export async function updatePlan(tx: Tx, actor: PlatformActor, planId: string, input: PlanValues, moveGarages = false): Promise<{ moved: number }> {
  const v = normalisePlanCycle(input);
  const [before] = await tx.select().from(plan).where(eq(plan.id, planId)).for("update");
  if (!before) throw new PlanError("This plan no longer exists.");
  if (v.code !== before.code) {
    // tenant-scope: is this plan used by any garage
    const [used] = await tx.select({ id: garageSubscription.id }).from(garageSubscription).where(eq(garageSubscription.planId, planId)).limit(1);
    if (used) throw new PlanError("Garages have used this plan, so its code can't change.", "code");
    if (await codeTaken(tx, plan, v.code, planId)) throw new PlanError("Another plan uses this code.", "code");
  }
  let moving: { id: string; name: string }[] = [];
  if (v.billingCycle !== before.billingCycle) {
    if (!v.billingCycle) throw new PlanError("Choose a billing cycle.", "billingCycle");
    const dropped = planCycles(before).filter((c) => !offersCycle(v, c));
    if (dropped.length) {
      await checkWaitingRequests(tx, planId, dropped);
      moving = await garagesOnCycles(tx, planId, dropped);
      if (moving.length && !moveGarages) throw new PlanCycleImpactError(moving.map((g) => g.name), dropped, v.billingCycle);
    }
  }
  const changed = Object.fromEntries(Object.entries(v).filter(([k, val]) => before[k as keyof typeof before] !== val));
  if (Object.keys(changed).length === 0) return { moved: 0 };
  await tx.update(plan).set(v).where(eq(plan.id, planId));
  await audit(tx, actor, {
    action: "update",
    entityType: "plan",
    entityId: planId,
    summary: `Updated plan ${v.name}`,
    before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]])),
    after: changed,
  });
  let moved = 0;
  for (const g of moving) {
    if (await followPlanCycle(tx, { kind: "platform", ctx: actor as PlatformContext }, g.id, planId, v, v.billingCycle!)) moved++;
  }
  return { moved };
}

/**
 * Garages that would lose each removed module: live on this plan and without an override for it
 * (an "on" override keeps the module; an "off" one already hides it).
 */
export async function planAccessImpact(conn: DbOrTx, planId: string, removed: readonly ModuleKey[]): Promise<AccessImpact> {
  if (removed.length === 0) return [];
  const garages = await conn
    .select({ id: garage.id, name: garage.name })
    .from(garageSubscription)
    .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
    .where(and(eq(garageSubscription.planId, planId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]), sql`${garage.deletedAt} is null`));
  if (garages.length === 0) return [];
  const overrides = await conn
    .select({ garageId: garageModuleOverride.garageId, moduleKey: garageModuleOverride.moduleKey })
    .from(garageModuleOverride)
    .where(and(inArray(garageModuleOverride.garageId, garages.map((g) => g.id)), inArray(garageModuleOverride.moduleKey, [...removed])));
  const has = new Set(overrides.map((o) => `${o.garageId}:${o.moduleKey}`));
  return removed
    .map((moduleKey) => ({ moduleKey, label: moduleDef(moduleKey).label, garages: garages.filter((g) => !has.has(`${g.id}:${moduleKey}`)) }))
    .filter((i) => i.garages.length > 0);
}

/** Rewrite plan_module for one plan. Returns the modules added and removed. */
export async function savePlanModules(tx: Tx, actor: PlatformActor, planId: string, keys: readonly string[], acknowledge = false) {
  const [p] = await tx.select({ id: plan.id, name: plan.name }).from(plan).where(eq(plan.id, planId)).for("update");
  if (!p) throw new PlanError("This plan no longer exists.");
  const next = normalisePlanModules(keys);
  const current = (await tx.select({ key: planModule.moduleKey }).from(planModule).where(eq(planModule.planId, planId))).map((r) => r.key);
  const added = next.filter((k) => !current.includes(k));
  const removed = normalisePlanModules(current).filter((k) => !next.includes(k));
  // Unknown keys left over from an older registry are cleaned up too.
  const stray = current.filter((k) => !next.includes(k as ModuleKey) && !removed.includes(k as ModuleKey));
  if (added.length === 0 && removed.length === 0 && stray.length === 0) return { added, removed };

  if (!acknowledge) {
    const impact = await planAccessImpact(tx, planId, removed);
    if (impact.length) throw new PlanAccessImpactError(impact);
  }
  await tx.delete(planModule).where(and(eq(planModule.planId, planId), notInArray(planModule.moduleKey, next)));
  if (added.length) await tx.insert(planModule).values(added.map((moduleKey) => ({ planId, moduleKey }))).onConflictDoNothing();
  const names = (ks: readonly ModuleKey[]) => ks.map((k) => moduleDef(k).label).join(", ");
  await audit(tx, actor, {
    action: "update",
    entityType: "plan_module",
    entityId: planId,
    summary: `Plan access for ${p.name}: ${[added.length ? `added ${names(added)}` : "", removed.length ? `removed ${names(removed)}` : ""].filter(Boolean).join("; ") || "cleaned up unknown modules"}`,
    before: { modules: current },
    after: { modules: next },
  });
  return { added, removed };
}

/**
 * Rewrite plan_addon for one plan: which add-ons its garages can buy. Add-ons a garage already
 * has are not touched; unticking only stops new purchases on this plan.
 */
export async function savePlanAddons(tx: Tx, actor: PlatformActor, planId: string, addonIds: readonly string[]) {
  const [p] = await tx.select({ id: plan.id, name: plan.name }).from(plan).where(eq(plan.id, planId));
  if (!p) throw new PlanError("This plan no longer exists.");
  const all = await tx.select({ id: addon.id, name: addon.name }).from(addon);
  const known = new Map(all.map((a) => [a.id, a.name]));
  const next = [...new Set(addonIds)].filter((id) => known.has(id));
  const current = (await tx.select({ id: planAddon.addonId }).from(planAddon).where(eq(planAddon.planId, planId))).map((r) => r.id);
  const added = next.filter((id) => !current.includes(id));
  const removed = current.filter((id) => !next.includes(id));
  if (added.length === 0 && removed.length === 0) return { added, removed };
  if (removed.length) await tx.delete(planAddon).where(and(eq(planAddon.planId, planId), inArray(planAddon.addonId, removed)));
  if (added.length) await tx.insert(planAddon).values(added.map((addonId) => ({ planId, addonId }))).onConflictDoNothing();
  const names = (ids: readonly string[]) => ids.map((id) => known.get(id)).join(", ");
  await audit(tx, actor, {
    action: "update",
    entityType: "plan_addon",
    entityId: planId,
    summary: `Add-ons for ${p.name}: ${[added.length ? `added ${names(added)}` : "", removed.length ? `removed ${names(removed)}` : ""].filter(Boolean).join("; ")}`,
    before: { addons: current },
    after: { addons: next },
  });
  return { added, removed };
}

// ---------- Add-ons ----------

export type AddonValues = { code: string; name: string; unit: string; price: number; isActive: boolean };

export async function saveAddon(tx: Tx, actor: PlatformActor, id: string | null, v: AddonValues) {
  if (!id) {
    if (await codeTaken(tx, addon, v.code)) throw new PlanError("Another add-on uses this code.", "code");
    const [row] = await tx.insert(addon).values(v).returning({ id: addon.id });
    // A new add-on is offered on every current plan; untick it per plan in the plan form.
    const plans = await tx.select({ id: plan.id }).from(plan).where(isNull(plan.archivedAt));
    if (plans.length) await tx.insert(planAddon).values(plans.map((p) => ({ planId: p.id, addonId: row!.id }))).onConflictDoNothing();
    await audit(tx, actor, { action: "create", entityType: "addon", entityId: row!.id, summary: `Created add-on ${v.name} (offered on ${plans.length} plan${plans.length === 1 ? "" : "s"})`, after: v });
    return row!.id;
  }
  const [before] = await tx.select().from(addon).where(eq(addon.id, id)).for("update");
  if (!before) throw new PlanError("This add-on no longer exists.");
  if (v.code !== before.code) {
    // tenant-scope: is this add-on bought by any garage
    const [used] = await tx.select({ id: garageAddon.id }).from(garageAddon).where(eq(garageAddon.addonId, id)).limit(1);
    if (used) throw new PlanError("Garages have used this add-on, so its code can't change.", "code");
    if (await codeTaken(tx, addon, v.code, id)) throw new PlanError("Another add-on uses this code.", "code");
  }
  const changed = Object.fromEntries(Object.entries(v).filter(([k, val]) => before[k as keyof typeof before] !== val));
  if (Object.keys(changed).length === 0) return id;
  await tx.update(addon).set(v).where(eq(addon.id, id));
  await audit(tx, actor, {
    action: "update",
    entityType: "addon",
    entityId: id,
    summary: `Updated add-on ${v.name}`,
    before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]])),
    after: changed,
  });
  return id;
}

/** Delete an add-on nobody has bought; otherwise switch it off instead. */
export async function deleteAddon(tx: Tx, actor: PlatformActor, id: string) {
  const [before] = await tx.select().from(addon).where(eq(addon.id, id)).for("update");
  if (!before) throw new PlanError("This add-on no longer exists.");
  // tenant-scope: is this add-on bought by any garage
  const [used] = await tx.select({ id: garageAddon.id }).from(garageAddon).where(eq(garageAddon.addonId, id)).limit(1);
  if (used) throw new PlanError("Garages have bought this add-on. Mark it inactive instead.");
  await tx.delete(addon).where(eq(addon.id, id));
  await audit(tx, actor, { action: "delete", entityType: "addon", entityId: id, summary: `Deleted add-on ${before.name}`, before });
}

/**
 * Delete a plan no garage has ever been on; its plan access and plan services go with it.
 * Subscriptions are billing records, so a plan with any (live or past) stays: set it Inactive.
 */
export async function deletePlan(tx: Tx, actor: PlatformActor, id: string) {
  const [before] = await tx.select().from(plan).where(eq(plan.id, id)).for("update");
  if (!before) throw new PlanError("This plan no longer exists.");
  // tenant-scope: console checks every garage's subscriptions for this plan
  const subs = await tx.select({ status: garageSubscription.status }).from(garageSubscription).where(eq(garageSubscription.planId, id));
  const live = subs.filter((s) => ["trialing", "active", "past_due"].includes(s.status)).length;
  if (live) throw new PlanError(`${live} ${live === 1 ? "garage is" : "garages are"} on ${before.name}. Move ${live === 1 ? "it" : "them"} to another plan first, or set this plan Inactive.`);
  if (subs.length) {
    // Garages' past subscriptions point at it: archive instead of removing the row, so their
    // history keeps the plan's name and prices. It leaves every list and can't be chosen again;
    // its code is freed so a new plan can use it.
    const code = `${before.code}-archived-${id.slice(0, 8)}`.slice(0, 60);
    await tx
      .update(plan)
      .set({ archivedAt: new Date(), isActive: false, isPublic: false, isPopular: false, code })
      .where(eq(plan.id, id));
    await audit(tx, actor, { action: "delete", entityType: "plan", entityId: id, summary: `Deleted plan ${before.name} (kept for ${subs.length} past subscription${subs.length === 1 ? "" : "s"})`, before, after: { archived: true, code } });
    return { archived: true as const };
  }
  await tx.delete(plan).where(eq(plan.id, id));
  await audit(tx, actor, { action: "delete", entityType: "plan", entityId: id, summary: `Deleted plan ${before.name}`, before });
  return { archived: false as const };
}
