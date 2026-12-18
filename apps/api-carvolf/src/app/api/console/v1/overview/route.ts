import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { garageOverview, jobOverview, planOverview } from "@bms-carvolf/core/features/platform/overview/queries";

/**
 * GET /api/console/v1/overview: the console's opening figures, as the /admin page shows them. Each
 * block is null unless the admin has its area, exactly as on the web. Money in paise.
 */
export const GET = consoleRoute({ area: null }, async (_request, ctx) => {
  const can = (area: (typeof ctx.platform.areas)[number]) => ctx.platform.areas.includes(area);
  const now = new Date();
  const [garages, jobs, plans] = await Promise.all([
    can("garages") ? garageOverview(now) : null,
    can("garages") ? jobOverview(now) : null,
    can("garages") || can("plans") ? planOverview() : null,
  ]);
  const month = ({ key, short, value }: { key: string; short: string; value: number }) => ({ month: key, label: short, value });
  return ok({
    garages: garages && {
      byStatus: garages.byStatus,
      newGarages: garages.newGarages.map(month),
      newThisMonth: garages.newThisMonth,
      byState: garages.byState,
      topByVehicles: garages.topByVehicles,
      vehicles: garages.vehicles,
    },
    jobs: jobs && { series: jobs.series.map(month), thisMonth: jobs.thisMonth },
    plans: plans && { byPlan: plans.byPlan.map(({ code, name, n }) => ({ code, name, n })), mrr: plans.mrr, paying: plans.paying, trials: plans.trials },
  });
});
