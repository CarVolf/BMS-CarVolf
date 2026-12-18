import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { savePlanAction } from "@bms-carvolf/core/features/platform/plans/actions";
import { listAddons, listPlans, subscriptionTotals } from "@bms-carvolf/core/features/platform/plans/queries";
import type { PlanInput } from "@bms-carvolf/core/features/platform/plans/schemas";

/**
 * GET /api/console/v1/plans: the plans and add-ons garages can be on, with live usage, and the subscription
 * totals, as the web's Plans pages show them. Prices are in paise; null means "contact sales" (plans) or unlimited
 * (limits). Each plan carries what the edit form needs: its display order, the add-ons it offers, and whether garages
 * have used it (then its code is locked).
 */
export const GET = consoleRoute({ area: "plans" }, async () => {
  const [plans, addons, totals] = await Promise.all([listPlans(), listAddons(), subscriptionTotals()]);
  return ok({
    plans: plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      priceMonthly: p.priceMonthly,
      priceYearly: p.priceYearly,
      maxBranches: p.maxBranches,
      maxStaff: p.maxStaff,
      maxVehiclesPerMonth: p.maxVehiclesPerMonth,
      trialDays: p.trialDays,
      sortOrder: p.sortOrder,
      isPopular: p.isPopular,
      isPublic: p.isPublic,
      isActive: p.isActive,
      liveGarages: p.liveGarages,
      everUsed: p.everUsed,
      addonIds: p.addonIds,
    })),
    addons: addons.map((a) => ({ id: a.id, code: a.code, name: a.name, unit: a.unit, price: a.price, isActive: a.isActive, garages: a.garages })),
    totals,
  });
});

/**
 * POST /api/console/v1/plans with the web form's fields (prices in rupees and limits as text, "" for contact sales or
 * unlimited; addonIds optional): create a plan through the web's own action. Super Admin only, as on the web.
 */
export const POST = consoleRoute({ area: "plans", superAdmin: true }, async (request) => {
  return fromAction(await savePlanAction(null, (await readJson(request)) as PlanInput), 201);
});
