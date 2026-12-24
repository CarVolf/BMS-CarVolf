import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { garage, garageChangeRequest, garageSubscription, plan } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { logActivity, type AuditAction } from "../../server/audit";
import { logPlatformActivity } from "../../server/platform-audit";
import type { GarageContext, PlatformContext } from "../../server/auth/session";
import {
  classifySwitch,
  cycleRefusal,
  CYCLE_LABELS,
  downgradeRefusal,
  garageStatusFor,
  limitBreaches,
  offersCycle,
  periodEnd,
  periodPrice,
  trialEnd,
  type BillingCycle,
  type PlanPrices,
} from "../subscription/rules";
import { garageUsage, liveSubscription } from "../subscription/usage";

/*
 * Subscriptions. A garage has at most one live row (trialing / active / past_due); a plan change
 * closes it and opens a new one so history stays readable. Every function runs in the caller's
 * transaction, locks the garage row first (so two changes can't interleave) and writes the
 * activity log in the same transaction. Used by the console and by the garage-side screen.
 */

export type SubscriptionActor =
  | { kind: "platform"; ctx: PlatformContext }
  | { kind: "garage"; ctx: Pick<GarageContext, "user" | "garage" | "staff"> };

export class SubscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubscriptionError";
  }
}

type AuditEntry = { action: AuditAction; entityType: string; entityId?: string; summary?: string; before?: unknown; after?: unknown };

async function audit(tx: Tx, actor: SubscriptionActor, garageId: string, entry: AuditEntry) {
  if (actor.kind === "platform") await logPlatformActivity(tx, actor.ctx, garageId, entry);
  else await logActivity(tx, actor.ctx, entry);
}

/** Locks the garage row and checks a garage-side actor is acting on its own garage. */
async function lockGarage(tx: Tx, actor: SubscriptionActor, garageId: string) {
  if (actor.kind === "garage" && actor.ctx.garage?.id !== garageId) throw new SubscriptionError("You can only change your own garage's plan.");
  const [row] = await tx
    .select({ id: garage.id, status: garage.status, name: garage.name })
    .from(garage)
    .where(and(eq(garage.id, garageId), isNull(garage.deletedAt)))
    .for("update");
  if (!row) throw new SubscriptionError("This garage no longer exists.");
  return row;
}

/** Keep garage.status (trial / active) in step with the live subscription; other statuses are left alone. */
async function syncGarageStatus(tx: Tx, current: { id: string; status: string }, subscriptionStatus: string) {
  if (current.status !== "trial" && current.status !== "active") return;
  const next = garageStatusFor({ status: subscriptionStatus });
  if (next !== current.status) await tx.update(garage).set({ status: next }).where(eq(garage.id, current.id));
}

const label = (name: string, cycle: BillingCycle) => `${name} (${CYCLE_LABELS[cycle].toLowerCase()})`;

/**
 * Move a garage to another plan or cycle. Refused when current usage is over the target plan's
 * limits (only possible on a downgrade). A running trial carries over with its end date;
 * otherwise the new period starts now. `paid`: CarVolf has confirmed payment for this plan and
 * cycle, so a full period starts now even during a trial.
 */
export async function changePlan(
  tx: Tx,
  actor: SubscriptionActor,
  garageId: string,
  planId: string,
  cycle: BillingCycle,
  opts: { note?: string; requestId?: string; paid?: boolean } = {},
): Promise<{ subscriptionId: string; status: "trialing" | "active" }> {
  const g = await lockGarage(tx, actor, garageId);
  const [target] = await tx.select().from(plan).where(and(eq(plan.id, planId), eq(plan.isActive, true)));
  if (!target) throw new SubscriptionError("This plan is no longer available.");
  if (!offersCycle(target, cycle)) throw new SubscriptionError(cycleRefusal(target.name, target));
  const live = await liveSubscription(tx, garageId);
  if (live && live.planId === planId && live.cycle === cycle) throw new SubscriptionError(`The garage is already on ${label(target.name, cycle)}.`);

  const breaches = limitBreaches(await garageUsage(tx, garageId), target);
  if (breaches.length) throw new SubscriptionError(downgradeRefusal(target.name, breaches));

  const now = new Date();
  if (live) {
    await tx.update(garageSubscription).set({ status: "expired", currentPeriodEnd: now }).where(and(eq(garageSubscription.id, live.id), eq(garageSubscription.garageId, garageId)));
  }
  const keepTrial = cycle !== "infinite" && !opts.paid && live?.status === "trialing" && live.trialEndsAt != null && live.trialEndsAt > now;
  const status = keepTrial ? ("trialing" as const) : ("active" as const);
  const [row] = await tx
    .insert(garageSubscription)
    .values({
      garageId,
      planId,
      cycle,
      status,
      price: periodPrice(target, cycle),
      trialEndsAt: keepTrial ? live!.trialEndsAt : null,
      currentPeriodStart: now,
      currentPeriodEnd: keepTrial ? live!.trialEndsAt! : periodEnd(now, cycle),
    })
    .returning({ id: garageSubscription.id });
  await syncGarageStatus(tx, g, status);
  await audit(tx, actor, garageId, {
    action: "update",
    entityType: "garage_subscription",
    entityId: row!.id,
    summary: live
      ? `Plan changed from ${label(live.planName, live.cycle)} to ${label(target.name, cycle)}${opts.note ? `: ${opts.note}` : ""}`
      : `Plan started: ${label(target.name, cycle)}${opts.note ? `: ${opts.note}` : ""}`,
    before: live ? { planId: live.planId, plan: live.planName, cycle: live.cycle, status: live.status } : null,
    after: { planId, plan: target.name, cycle, status, ...(opts.requestId ? { requestId: opts.requestId } : {}) },
  });
  return { subscriptionId: row!.id, status };
}

/**
 * Follow a plan whose billing cycle the console changed: the garage stays on the plan and moves
 * to `cycle` at the plan's new price. Between monthly and yearly the status, trial and period end
 * are kept, so no garage loses days it paid for or gains a longer period it didn't. To or from
 * infinite a new period starts now. Limits aren't checked: the plan is the one it already has.
 */
export async function followPlanCycle(tx: Tx, actor: SubscriptionActor, garageId: string, planId: string, prices: PlanPrices, cycle: BillingCycle): Promise<boolean> {
  const g = await lockGarage(tx, actor, garageId);
  const live = await liveSubscription(tx, garageId);
  if (!live || live.planId !== planId || live.cycle === cycle) return false;
  const now = new Date();
  const restart = cycle === "infinite" || live.cycle === "infinite";
  const status = restart ? ("active" as const) : live.status;
  await tx
    .update(garageSubscription)
    // A period that already ended keeps its own end date.
    .set({ status: "expired", currentPeriodEnd: live.currentPeriodEnd < now ? live.currentPeriodEnd : now })
    .where(and(eq(garageSubscription.id, live.id), eq(garageSubscription.garageId, garageId)));
  const [row] = await tx
    .insert(garageSubscription)
    .values({
      garageId,
      planId,
      cycle,
      status,
      seats: live.seats,
      price: periodPrice(prices, cycle),
      trialEndsAt: restart ? null : live.trialEndsAt,
      currentPeriodStart: restart ? now : live.currentPeriodStart,
      currentPeriodEnd: restart ? periodEnd(now, cycle) : live.currentPeriodEnd,
    })
    .returning({ id: garageSubscription.id, price: garageSubscription.price, currentPeriodEnd: garageSubscription.currentPeriodEnd });
  await syncGarageStatus(tx, g, status);
  await audit(tx, actor, garageId, {
    action: "update",
    entityType: "garage_subscription",
    entityId: row!.id,
    summary: `Billing changed from ${label(live.planName, live.cycle)} to ${CYCLE_LABELS[cycle].toLowerCase()} with the plan`,
    before: { planId, cycle: live.cycle, status: live.status, price: live.price, trialEndsAt: live.trialEndsAt, currentPeriodEnd: live.currentPeriodEnd },
    after: { planId, cycle, status, price: row!.price, currentPeriodEnd: row!.currentPeriodEnd },
  });
  return true;
}

/** Add days to a running trial (from its end, or from today if it has lapsed). */
export async function extendTrial(tx: Tx, actor: SubscriptionActor, garageId: string, days: number): Promise<{ trialEndsAt: Date }> {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new SubscriptionError("Extend a trial by 1 to 90 days.");
  await lockGarage(tx, actor, garageId);
  const live = await liveSubscription(tx, garageId);
  if (!live || live.status !== "trialing") throw new SubscriptionError("Only a running trial can be extended.");
  const now = new Date();
  const from = live.trialEndsAt && live.trialEndsAt > now ? live.trialEndsAt : now;
  const ends = trialEnd(from, days);
  await tx.update(garageSubscription).set({ trialEndsAt: ends, currentPeriodEnd: ends }).where(and(eq(garageSubscription.id, live.id), eq(garageSubscription.garageId, garageId)));
  await audit(tx, actor, garageId, {
    action: "update",
    entityType: "garage_subscription",
    entityId: live.id,
    summary: `Trial extended by ${days} days`,
    before: { trialEndsAt: live.trialEndsAt },
    after: { trialEndsAt: ends },
  });
  return { trialEndsAt: ends };
}

/**
 * End the live subscription now. The garage keeps only always-on modules (Overview, Profile,
 * Settings, Subscription) until a plan is started again with changePlan.
 */
export async function cancelSubscription(tx: Tx, actor: SubscriptionActor, garageId: string, reason: string): Promise<void> {
  await lockGarage(tx, actor, garageId);
  const live = await liveSubscription(tx, garageId);
  if (!live) throw new SubscriptionError("This garage has no live plan to cancel.");
  await tx.update(garageSubscription).set({ status: "cancelled", cancelledAt: new Date() }).where(and(eq(garageSubscription.id, live.id), eq(garageSubscription.garageId, garageId)));
  await audit(tx, actor, garageId, {
    action: "status_change",
    entityType: "garage_subscription",
    entityId: live.id,
    summary: `Cancelled ${label(live.planName, live.cycle)}: ${reason}`,
    before: { status: live.status },
    after: { status: "cancelled", reason },
  });
}

// ---------- Garage-side switch ----------

export const PLAN_REQUEST = { entityType: "subscription", field: "plan" } as const;
export type PlanRequestValue = { planId: string; planName: string; cycle: BillingCycle };

/**
 * The owner's Switch Plan. A downgrade that needs no payment applies now (still refused over
 * limits); upgrades, yearly commitments and contact-sales plans file a garage_change_request
 * (entityType "subscription", field "plan") for CarVolf, replacing any request still waiting.
 */
export async function switchPlanFromGarage(
  tx: Tx,
  ctx: Pick<GarageContext, "user" | "garage" | "staff">,
  planId: string,
  cycle: BillingCycle,
): Promise<{ kind: "changed" | "requested"; planName: string }> {
  const garageId = ctx.garage!.id;
  const actor: SubscriptionActor = { kind: "garage", ctx };
  await lockGarage(tx, actor, garageId);
  const [target] = await tx.select().from(plan).where(and(eq(plan.id, planId), eq(plan.isActive, true), eq(plan.isPublic, true)));
  if (!target) throw new SubscriptionError("This plan is no longer available.");
  if (!offersCycle(target, cycle)) throw new SubscriptionError(cycleRefusal(target.name, target));
  const live = await liveSubscription(tx, garageId);
  const kind = classifySwitch(
    live ? { planId: live.planId, cycle: live.cycle, prices: { priceMonthly: live.priceMonthly, priceYearly: live.priceYearly } } : null,
    { planId: target.id, prices: target },
    cycle,
  );
  if (kind === "same") throw new SubscriptionError(`You're already on ${label(target.name, cycle)}.`);
  if (kind === "immediate") {
    await changePlan(tx, actor, garageId, planId, cycle);
    return { kind: "changed", planName: target.name };
  }

  const requested: PlanRequestValue = { planId: target.id, planName: target.name, cycle };
  const current: PlanRequestValue | null = live ? { planId: live.planId, planName: live.planName, cycle: live.cycle } : null;
  const [pending] = await tx
    .select({ id: garageChangeRequest.id })
    .from(garageChangeRequest)
    .where(
      and(
        eq(garageChangeRequest.garageId, garageId),
        eq(garageChangeRequest.entityType, PLAN_REQUEST.entityType),
        eq(garageChangeRequest.entityId, garageId),
        eq(garageChangeRequest.field, PLAN_REQUEST.field),
        eq(garageChangeRequest.status, "pending"),
      ),
    )
    .for("update");
  let requestId: string;
  if (pending) {
    await tx
      .update(garageChangeRequest)
      .set({ currentValue: current, requestedValue: requested, requestedBy: ctx.user.id })
      .where(and(eq(garageChangeRequest.id, pending.id), eq(garageChangeRequest.garageId, garageId)));
    requestId = pending.id;
  } else {
    const [row] = await tx
      .insert(garageChangeRequest)
      .values({
        garageId,
        entityType: PLAN_REQUEST.entityType,
        entityId: garageId,
        field: PLAN_REQUEST.field,
        currentValue: current,
        requestedValue: requested,
        requestedBy: ctx.user.id,
      })
      .returning({ id: garageChangeRequest.id });
    requestId = row!.id;
  }
  await audit(tx, actor, garageId, {
    action: "create",
    entityType: "garage_change_request",
    entityId: requestId,
    summary: `Requested a move to ${label(target.name, cycle)}`,
    before: current,
    after: requested,
  });
  return { kind: "requested", planName: target.name };
}
