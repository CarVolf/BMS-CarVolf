import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../server/db";
import { addon, garageAddon, garageChangeRequest, plan, planAddon, planModule } from "@bms-carvolf/database/schema";
import { requireModule } from "../../server/auth/session";
import { ALWAYS_ON, CURRENT_RELEASE, MODULES, type ModuleKey } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import { PLAN_REQUEST, type PlanRequestValue } from "../platform/subscriptions";
import { garageUsage, liveSubscription } from "./usage";
import { periodPrice } from "./rules";
import { acceptsPayments, paymentsForPlanRequests } from "../platform/payments/queries";

/** Everything the owner's /subscription screen shows, for the signed-in garage only. */
export async function getSubscriptionOverview() {
  const ctx = await requireModule("subscription");
  const g = ctx.garage.id;
  const [live, usage, plans, modules, addons, planAddons, mine, request] = await Promise.all([
    liveSubscription(db, g),
    garageUsage(db, g),
    db
      .select({
        id: plan.id,
        code: plan.code,
        name: plan.name,
        description: plan.description,
        priceMonthly: plan.priceMonthly,
        priceYearly: plan.priceYearly,
        maxBranches: plan.maxBranches,
        maxStaff: plan.maxStaff,
        maxVehiclesPerMonth: plan.maxVehiclesPerMonth,
        isPopular: plan.isPopular,
      })
      .from(plan)
      .where(and(eq(plan.isActive, true), eq(plan.isPublic, true)))
      .orderBy(asc(plan.sortOrder)),
    db.select({ planId: planModule.planId, key: planModule.moduleKey }).from(planModule),
    db.select({ id: addon.id, name: addon.name, unit: addon.unit, price: addon.price }).from(addon).where(eq(addon.isActive, true)).orderBy(asc(addon.name)),
    db.select({ planId: planAddon.planId, addonId: planAddon.addonId }).from(planAddon),
    db
      .select({ addonId: garageAddon.addonId, quantity: garageAddon.quantity, endsAt: garageAddon.endsAt })
      .from(garageAddon)
      .where(and(eq(garageAddon.garageId, g), or(isNull(garageAddon.endsAt), gt(garageAddon.endsAt, new Date())))),
    db
      .select({ id: garageChangeRequest.id, requestedValue: garageChangeRequest.requestedValue, createdAt: garageChangeRequest.createdAt })
      .from(garageChangeRequest)
      .where(
        and(
          eq(garageChangeRequest.garageId, g),
          eq(garageChangeRequest.entityType, PLAN_REQUEST.entityType),
          eq(garageChangeRequest.field, PLAN_REQUEST.field),
          inArray(garageChangeRequest.status, ["pending"]),
        ),
      )
      .orderBy(desc(garageChangeRequest.createdAt))
      .limit(1),
  ]);

  const pending = request[0] ? { id: request[0].id, ...(request[0].requestedValue as PlanRequestValue), createdAt: request[0].createdAt } : null;
  const [payments, accepting] = pending ? await Promise.all([paymentsForPlanRequests([g], [pending.id]), acceptsPayments()]) : [[], false];
  const wanted = pending && plans.find((p) => p.id === pending.planId);

  const shown = MODULES.filter((m) => m.release <= CURRENT_RELEASE && !ALWAYS_ON.includes(m.key) && moduleReleased(m.key));
  const modulesFor = (planId: string) => {
    const keys = new Set(modules.filter((m) => m.planId === planId).map((m) => m.key as ModuleKey));
    return shown.filter((m) => keys.has(m.key)).map((m) => m.label);
  };
  return {
    garageName: ctx.garage.name,
    live,
    usage,
    plans: plans.map((p) => ({ ...p, modules: modulesFor(p.id) })),
    // The garage's plan decides which add-ons it can buy; ones it already has stay listed.
    addons: addons
      .map((a) => ({ ...a, active: mine.filter((m) => m.addonId === a.id).reduce((n, m) => n + m.quantity, 0) }))
      .filter((a) => a.active > 0 || planAddons.some((pa) => pa.planId === live?.planId && pa.addonId === a.id)),
    pendingRequest: pending
      ? {
          planName: pending.planName,
          cycle: pending.cycle,
          createdAt: pending.createdAt,
          /** One billing period, in paise; null for contact-sales plans and while CarVolf has no receiving account. */
          amountDue: accepting && wanted ? periodPrice(wanted, pending.cycle) : null,
          /** Money already sent for this request, or a reference CarVolf turned down. */
          payment: payments.find((p) => p.status === "submitted" || p.status === "confirmed") ?? payments.find((p) => p.status === "rejected") ?? null,
        }
      : null,
  };
}
export type SubscriptionOverview = Awaited<ReturnType<typeof getSubscriptionOverview>>;
export type PlanCard = SubscriptionOverview["plans"][number];
