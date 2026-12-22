import "server-only";
import { and, asc, count, desc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { db } from "../../server/db";
import { cachedBays } from "../../server/reference-cache";
import { bay, branch, branchProduct, city, garageSubscription, job, plan, state } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { requireModule } from "../../server/auth/session";
import { pendingChanges } from "../settings/change-requests";
import { branchLines } from "@bms-carvolf/config/products";
import { parseBranchDetails } from "./schemas";
import { CLOSED_STAGES } from "../jobs/service";

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

/** The live plan's branch allowance. null max = unlimited; no live subscription = 1. */
export async function branchAllowance(garageId: string) {
  const [[sub], [{ n }]] = await Promise.all([
    db
      .select({ planName: plan.name, maxBranches: plan.maxBranches })
      .from(garageSubscription)
      .innerJoin(plan, eq(garageSubscription.planId, plan.id))
      .where(and(eq(garageSubscription.garageId, garageId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])))
      .orderBy(desc(garageSubscription.currentPeriodEnd))
      .limit(1),
    db.select({ n: count() }).from(branch).where(liveInGarage(branch, garageId)),
  ]);
  const max = sub ? sub.maxBranches : 1;
  return { planName: sub?.planName ?? null, max, used: n, canAdd: max === null || n < max };
}

export async function listBranches() {
  const ctx = await requireModule("branches");
  const g = ctx.garage.id;
  const bays = db
    .select({ branchId: bay.branchId, n: count().as("n") })
    .from(bay)
    .where(and(eq(bay.garageId, g), eq(bay.isActive, true)))
    .groupBy(bay.branchId)
    .as("b");
  const [rows, allowance] = await Promise.all([
    db
      .select({
        id: branch.id,
        name: branch.name,
        code: branch.code,
        type: branch.type,
        isPrimary: branch.isPrimary,
        phone: branch.phone,
        status: branch.status,
        city: city.name,
        state: state.name,
        bays: bays.n,
      })
      .from(branch)
      .leftJoin(city, eq(branch.cityId, city.id))
      .leftJoin(state, eq(branch.stateId, state.id))
      .leftJoin(bays, eq(bays.branchId, branch.id))
      .where(liveInGarage(branch, g))
      .orderBy(desc(branch.isPrimary), asc(branch.name)),
    branchAllowance(g),
  ]);
  return { ctx, rows: rows.map((r) => ({ ...r, bays: Number(r.bays ?? 0) })), allowance };
}

export async function getBranch(id: string) {
  const ctx = await requireModule("branches");
  const g = ctx.garage.id;
  const [row] = await db
    .select({ branch, cityName: city.name, stateName: state.name })
    .from(branch)
    .leftJoin(city, eq(branch.cityId, city.id))
    .leftJoin(state, eq(branch.stateId, state.id))
    .where(liveInGarage(branch, g, eq(branch.id, id)));
  if (!row) return null;
  const [bays, pending, openJobs, lines] = await Promise.all([
    cachedBays(g, id),
    pendingChanges(g, "branch", [id]),
    db
      .select({ product: job.productKey, n: count() })
      .from(job)
      .where(and(eq(job.garageId, g), eq(job.branchId, id), notInArray(job.stage, CLOSED_STAGES)))
      .groupBy(job.productKey),
    db.select({ key: branchProduct.productKey }).from(branchProduct).where(and(eq(branchProduct.garageId, g), eq(branchProduct.branchId, id))),
  ]);
  return { ctx, ...row, details: parseBranchDetails(row.branch.details), bays, pending: pending[id] ?? {}, lines: branchLines(ctx.products, lines.map((r) => r.key)), openJobs: Object.fromEntries(openJobs.map((r) => [r.product, r.n])) as Record<string, number> };
}

export type BranchData = NonNullable<Awaited<ReturnType<typeof getBranch>>>;

/** Used by actions: is this branch live in the garage? */
export async function findBranch(garageId: string, id: string) {
  const [row] = await db.select().from(branch).where(and(eq(branch.garageId, garageId), eq(branch.id, id), isNull(branch.deletedAt)));
  return row ?? null;
}
