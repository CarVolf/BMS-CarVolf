import "server-only";
import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { notGarageAdmin } from "../staff/plan-count";
import { branch, customer, garageSubscription, job, plan, staff, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { liveInGarage, inGarage } from "@bms-carvolf/database/scope";
import type { DbOrTx } from "../../server/db/types";
import { LIVE_SUBSCRIPTION_STATUSES, type BillingCycle, type Usage } from "./rules";

/*
 * Usage and the live subscription for one garage. No authorisation here: callers (console
 * pages with requirePlatform, garage pages with requireModule, the subscription service in
 * its transaction) decide who may ask about which garage.
 */

const monthStartIST = sql`(date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

export async function garageUsage(conn: DbOrTx, garageId: string): Promise<Usage> {
  // Sequential on purpose: conn may be a transaction (one client), which can't run queries in parallel.
  const one = async (q: Promise<{ n: number }[]>) => (await q)[0]!.n;
  return {
    branches: await one(conn.select({ n: count() }).from(branch).where(liveInGarage(branch, garageId, eq(branch.status, "active")))),
    // Garage Admins don't count toward the plan's staff limit.
    staff: await one(conn.select({ n: count() }).from(staff).where(liveInGarage(staff, garageId, and(eq(staff.status, "active"), notGarageAdmin)))),
    vehicles: await one(conn.select({ n: count() }).from(vehicle).where(liveInGarage(vehicle, garageId))),
    customers: await one(conn.select({ n: count() }).from(customer).where(liveInGarage(customer, garageId))),
    vehiclesThisMonth: await one(conn.select({ n: count() }).from(job).where(inGarage(job, garageId, gte(job.checkedInAt, monthStartIST)))),
    jobSheetsThisMonth: await one(conn.select({ n: count() }).from(workOrder).where(inGarage(workOrder, garageId, gte(workOrder.createdAt, monthStartIST)))),
  };
}

export type LiveSubscription = {
  id: string;
  planId: string;
  planCode: string;
  planName: string;
  cycle: BillingCycle;
  status: "trialing" | "active" | "past_due";
  seats: number | null;
  price: number | null;
  trialEndsAt: Date | null;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  priceMonthly: number | null;
  priceYearly: number | null;
  maxBranches: number | null;
  maxStaff: number | null;
  maxVehiclesPerMonth: number | null;
  trialDays: number;
};

/** The one live (trialing / active / past_due) subscription with its plan, or null. */
export async function liveSubscription(conn: DbOrTx, garageId: string): Promise<LiveSubscription | null> {
  const [row] = await conn
    .select({
      id: garageSubscription.id,
      planId: garageSubscription.planId,
      planCode: plan.code,
      planName: plan.name,
      cycle: garageSubscription.cycle,
      status: garageSubscription.status,
      seats: garageSubscription.seats,
      price: garageSubscription.price,
      trialEndsAt: garageSubscription.trialEndsAt,
      currentPeriodStart: garageSubscription.currentPeriodStart,
      currentPeriodEnd: garageSubscription.currentPeriodEnd,
      priceMonthly: plan.priceMonthly,
      priceYearly: plan.priceYearly,
      maxBranches: plan.maxBranches,
      maxStaff: plan.maxStaff,
      maxVehiclesPerMonth: plan.maxVehiclesPerMonth,
      trialDays: plan.trialDays,
    })
    .from(garageSubscription)
    .innerJoin(plan, eq(garageSubscription.planId, plan.id))
    .where(and(eq(garageSubscription.garageId, garageId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION_STATUSES])));
  return row ? (row as LiveSubscription) : null;
}

