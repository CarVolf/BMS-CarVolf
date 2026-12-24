import "server-only";
import { and, count, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { branch, garage, garageSubscription, job, plan, state, vehicle } from "@bms-carvolf/database/schema";
import { LIVE_SUBSCRIPTION_STATUSES } from "../../subscription/rules";
import type { GarageStatus } from "../garages/schemas";

/*
 * Console overview figures. These read across every garage by design (CarVolf's own view);
 * callers check the console area first (requirePlatform in the page).
 */

const MONTHS = 6;
const IST = sql.raw(`'Asia/Kolkata'`);

/** The last six months in India time, oldest first, as "YYYY-MM" keys with labels. */
export function lastMonths(now = new Date(), months = MONTHS) {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const out: { key: string; short: string; long: string }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({
      key,
      short: d.toLocaleString("en-IN", { month: "short", timeZone: "UTC" }),
      long: d.toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }),
    });
  }
  return out;
}

function fill(months: ReturnType<typeof lastMonths>, rows: { month: string; n: number }[]) {
  const by = new Map(rows.map((r) => [r.month, Number(r.n)]));
  return months.map((m) => ({ ...m, value: by.get(m.key) ?? 0 }));
}

/** Garage figures for the overview: status split, growth, location, biggest garages, fleet size. */
export async function garageOverview(now = new Date()) {
  const months = lastMonths(now);
  const since = new Date(`${months[0]!.key}-01T00:00:00+05:30`);
  const live = isNull(garage.deletedAt);
  const month = sql<string>`to_char(${garage.createdAt} at time zone ${IST}, 'YYYY-MM')`;
  const vehicles = sql<number>`(select count(*) from ${vehicle} where ${vehicle.garageId} = "garage"."id" and ${vehicle.deletedAt} is null)`.mapWith(Number);

  const [byStatus, created, byState, top, [fleet], [newThisMonth]] = await Promise.all([
    db.select({ status: garage.status, n: count() }).from(garage).where(live).groupBy(garage.status),
    db.select({ month, n: count() }).from(garage).where(and(live, gte(garage.createdAt, since))).groupBy(month),
    // tenant-scope: console overview: primary branch state of every garage
    db
      .select({ name: state.name, n: count() })
      .from(branch)
      .innerJoin(garage, and(eq(garage.id, branch.garageId), live))
      .innerJoin(state, eq(state.id, branch.stateId))
      .where(and(eq(branch.isPrimary, true), isNull(branch.deletedAt)))
      .groupBy(state.name)
      .orderBy(desc(count()), state.name)
      .limit(6),
    db.select({ id: garage.id, name: garage.name, code: garage.code, vehicles }).from(garage).where(live).orderBy(desc(vehicles), garage.name).limit(5),
    // tenant-scope: console overview: vehicles across every live garage
    db
      .select({ n: count() })
      .from(vehicle)
      .innerJoin(garage, and(eq(garage.id, vehicle.garageId), live))
      .where(isNull(vehicle.deletedAt)),
    db
      .select({ n: count() })
      .from(garage)
      .where(and(live, gte(garage.createdAt, new Date(`${months[months.length - 1]!.key}-01T00:00:00+05:30`)))),
  ]);

  return {
    byStatus: byStatus.map((r) => ({ status: r.status as GarageStatus, n: r.n })),
    newGarages: fill(months, created),
    newThisMonth: newThisMonth?.n ?? 0,
    byState: byState.map((r) => ({ name: r.name, n: r.n })),
    topByVehicles: top.filter((t) => t.vehicles > 0),
    vehicles: fleet?.n ?? 0,
  };
}

/** Jobs opened per month across every garage (the platform's workload). */
export async function jobOverview(now = new Date()) {
  const months = lastMonths(now);
  const since = new Date(`${months[0]!.key}-01T00:00:00+05:30`);
  const month = sql<string>`to_char(${job.createdAt} at time zone ${IST}, 'YYYY-MM')`;
  // tenant-scope: console overview: job counts across every live garage
  const rows = await db
    .select({ month, n: count() })
    .from(job)
    .innerJoin(garage, and(eq(garage.id, job.garageId), isNull(garage.deletedAt)))
    .where(gte(job.createdAt, since))
    .groupBy(month);
  const series = fill(months, rows);
  return { series, thisMonth: series[series.length - 1]!.value };
}

/**
 * Live subscriptions by plan, and monthly recurring revenue: each paying subscription's
 * agreed price as a monthly figure (yearly ÷ 12). Trials count towards the plan split but
 * not towards revenue. Paise.
 */
export async function planOverview() {
  // tenant-scope: console overview: live subscriptions across every live garage
  const rows = await db
    .select({ code: plan.code, name: plan.name, sort: plan.sortOrder, billingCycle: plan.billingCycle, status: garageSubscription.status, cycle: garageSubscription.cycle, price: garageSubscription.price })
    .from(garageSubscription)
    .innerJoin(garage, and(eq(garage.id, garageSubscription.garageId), isNull(garage.deletedAt)))
    .innerJoin(plan, eq(plan.id, garageSubscription.planId))
    .where(inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION_STATUSES]));

  const byPlan = new Map<string, { code: string; name: string; sort: number; infinite: boolean; n: number }>();
  let mrr = 0;
  let paying = 0;
  for (const r of rows) {
    const p = byPlan.get(r.code) ?? { code: r.code, name: r.name, sort: r.sort, infinite: r.billingCycle === "infinite", n: 0 };
    p.n += 1;
    byPlan.set(r.code, p);
    if (r.status !== "trialing" && r.price) {
      paying += 1;
      mrr += r.cycle === "yearly" ? Math.round(r.price / 12) : r.price;
    }
  }
  return { byPlan: [...byPlan.values()].sort((a, b) => Number(a.infinite) - Number(b.infinite) || a.sort - b.sort), mrr, paying, trials: rows.filter((r) => r.status === "trialing").length };
}
