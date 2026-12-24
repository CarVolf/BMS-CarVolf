import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../server/db";
import { addon, garage, garageAddon, garageModuleOverride, garageSubscription, plan, planAddon, planModule, staff } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../../server/db/types";
import { notGarageAdmin } from "../../staff/plan-count";
import type { BillingCycle } from "../../subscription/rules";
import { subscriptionMrr, type SubscriptionFilters, type SubscriptionStatus } from "./schemas";
import { planOrder } from "../../subscription/plan-order";

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

export type PlanRow = typeof plan.$inferSelect & { liveGarages: number; everUsed: boolean; addonIds: string[] };

export async function listPlans(conn: DbOrTx = db): Promise<PlanRow[]> {
  // tenant-scope: console plan usage counts subscriptions across all garages
  const live = conn
    .select({ planId: garageSubscription.planId, n: count().as("n") })
    .from(garageSubscription)
    .where(inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]))
    .groupBy(garageSubscription.planId)
    .as("live");
  const rows = await conn
    .select({
      plan,
      liveGarages: sql<number>`coalesce(${live.n}, 0)::int`,
      everUsed: sql<boolean>`exists (select 1 from ${garageSubscription} where ${garageSubscription.planId} = ${plan.id})`,
      addonIds: sql<string[]>`coalesce((select array_agg(${planAddon.addonId}::text) from ${planAddon} where ${planAddon.planId} = "plan"."id"), '{}'::text[])`,
    })
    .from(plan)
    .leftJoin(live, eq(live.planId, plan.id))
    .where(isNull(plan.archivedAt))
    .orderBy(...planOrder);
  return rows.map((r) => ({ ...r.plan, liveGarages: r.liveGarages, everUsed: r.everUsed, addonIds: r.addonIds }));
}

export type PlanAccessData = {
  plans: { id: string; code: string; name: string; isActive: boolean; modules: string[]; garages: { id: string; name: string; overrides: string[] }[] }[];
};

/** Module × plan matrix, plus each plan's live garages and their overrides for the removal warning. */
export async function planAccessData(conn: DbOrTx = db): Promise<PlanAccessData> {
  const [plans, modules, garages] = await Promise.all([
    conn.select({ id: plan.id, code: plan.code, name: plan.name, isActive: plan.isActive }).from(plan).where(isNull(plan.archivedAt)).orderBy(...planOrder),
    conn.select({ planId: planModule.planId, key: planModule.moduleKey }).from(planModule),
    conn
      .select({
        planId: garageSubscription.planId,
        id: garage.id,
        name: garage.name,
        overrides: sql<string[]>`coalesce((select array_agg(${garageModuleOverride.moduleKey}) from ${garageModuleOverride} where ${garageModuleOverride.garageId} = ${garage.id}), '{}'::text[])`,
      })
      .from(garageSubscription)
      .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
      .where(and(inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]), isNull(garage.deletedAt)))
      .orderBy(asc(garage.name)),
  ]);
  return {
    plans: plans.map((p) => ({
      ...p,
      modules: modules.filter((m) => m.planId === p.id).map((m) => m.key),
      garages: garages.filter((g) => g.planId === p.id).map((g) => ({ id: g.id, name: g.name, overrides: g.overrides ?? [] })),
    })),
  };
}

export type SubscriptionRow = {
  id: string;
  garage: { id: string; name: string; code: string };
  planId: string;
  planName: string;
  cycle: BillingCycle;
  status: SubscriptionStatus;
  mrr: number | null;
  periodEnd: Date;
  trialEndsAt: Date | null;
  seatsUsed: number;
  maxStaff: number | null;
  /** Live, but the trial or period end has passed (renewal not recorded). */
  lapsed: boolean;
};

// Garage Admins never take a seat on any plan.
const seatsUsed = sql<number>`(select count(*)::int from ${staff} where ${staff.garageId} = "garage_subscription"."garage_id" and ${staff.status} = 'active' and ${staff.deletedAt} is null and ${staff.userId} is not null and ${notGarageAdmin})`;

export async function listSubscriptions(filters: SubscriptionFilters, q: string | undefined, page: number, size: number, conn: DbOrTx = db) {
  const where: (SQL | undefined)[] = [isNull(garage.deletedAt)];
  if (filters.status === "live") where.push(inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]));
  else if (filters.status !== "all") where.push(eq(garageSubscription.status, filters.status));
  if (filters.cycle) where.push(eq(garageSubscription.cycle, filters.cycle));
  if (filters.planId) where.push(eq(garageSubscription.planId, filters.planId));
  if (q) where.push(or(ilike(garage.name, `%${q}%`), ilike(garage.code, `%${q}%`)));
  const cond = and(...where);

  const [rows, [total]] = await Promise.all([
    conn
      .select({
        id: garageSubscription.id,
        garageId: garage.id,
        garageName: garage.name,
        garageCode: garage.code,
        planId: plan.id,
        planName: plan.name,
        priceMonthly: plan.priceMonthly,
        priceYearly: plan.priceYearly,
        maxStaff: plan.maxStaff,
        cycle: garageSubscription.cycle,
        status: garageSubscription.status,
        price: garageSubscription.price,
        periodEnd: garageSubscription.currentPeriodEnd,
        trialEndsAt: garageSubscription.trialEndsAt,
        seatsUsed,
        lapsed: sql<boolean>`${garageSubscription.status} in ('trialing', 'active', 'past_due') and coalesce(case when ${garageSubscription.status} = 'trialing' then ${garageSubscription.trialEndsAt} end, ${garageSubscription.currentPeriodEnd}) < now()`,
      })
      .from(garageSubscription)
      .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
      .innerJoin(plan, eq(plan.id, garageSubscription.planId))
      .where(cond)
      .orderBy(asc(garageSubscription.currentPeriodEnd), desc(garageSubscription.createdAt))
      .limit(size)
      .offset((page - 1) * size),
    conn
      .select({ n: count() })
      .from(garageSubscription)
      .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
      .where(cond),
  ]);
  return {
    total: total?.n ?? 0,
    rows: rows.map(
      (r): SubscriptionRow => ({
        id: r.id,
        garage: { id: r.garageId, name: r.garageName, code: r.garageCode },
        planId: r.planId,
        planName: r.planName,
        cycle: r.cycle,
        status: r.status,
        mrr: subscriptionMrr(r, r),
        periodEnd: r.periodEnd,
        trialEndsAt: r.trialEndsAt,
        seatsUsed: r.seatsUsed,
        maxStaff: r.maxStaff,
        lapsed: r.lapsed,
      }),
    ),
  };
}

/** Headline numbers across every live subscription (independent of the filters). */
export async function subscriptionTotals(conn: DbOrTx = db) {
  const rows = await conn
    .select({ status: garageSubscription.status, cycle: garageSubscription.cycle, price: garageSubscription.price, priceMonthly: plan.priceMonthly, priceYearly: plan.priceYearly })
    .from(garageSubscription)
    .innerJoin(plan, eq(plan.id, garageSubscription.planId))
    .innerJoin(garage, and(eq(garage.id, garageSubscription.garageId), isNull(garage.deletedAt)))
    .where(inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]));
  let mrr = 0;
  let unpriced = 0;
  for (const r of rows) {
    const m = subscriptionMrr(r, r);
    if (m == null) unpriced++;
    else mrr += m;
  }
  return { live: rows.length, trialing: rows.filter((r) => r.status === "trialing").length, pastDue: rows.filter((r) => r.status === "past_due").length, mrr, unpriced };
}

export type AddonRow = typeof addon.$inferSelect & { garages: number };

export async function listAddons(conn: DbOrTx = db): Promise<AddonRow[]> {
  const rows = await conn
    .select({
      addon,
      garages: sql<number>`(select count(distinct ${garageAddon.garageId})::int from ${garageAddon} where ${garageAddon.addonId} = "addon"."id" and (${garageAddon.endsAt} is null or ${garageAddon.endsAt} > now()))`,
    })
    .from(addon)
    .orderBy(asc(addon.name));
  return rows.map((r) => ({ ...r.addon, garages: r.garages }));
}
