import { jobProducts, productLabel } from "@bms-carvolf/config/products";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { overviewCsv } from "@bms-carvolf/core/features/overview/export";
import { ALL_BRANCHES, OVERVIEW_PERIOD_LABELS, overviewRange, parseOverviewFilters } from "@bms-carvolf/core/features/overview/periods";
import { headline, revenueSeries } from "@bms-carvolf/core/features/overview/queries";
import type { GarageContext } from "@bms-carvolf/core/server/auth/session";
import { exportCsv } from "@bms-carvolf/core/server/export";

/**
 * GET /overview/export?period=&branch=: headline numbers and the six-month series as CSV.
 * The branch must be one the person can see (parseOverviewFilters falls back to the active branch).
 */
export function GET(request: Request) {
  const branchOf = (sp: URLSearchParams, ctx: GarageContext) => {
    const f = parseOverviewFilters(sp, ctx.branches, ctx.branch.id);
    const picked = ctx.branches.find((b) => b.id === f.branch);
    return {
      f,
      name: f.branch === ALL_BRANCHES ? "All Branches" : (picked?.name ?? ctx.branch.name),
      code: f.branch === ALL_BRANCHES ? "all" : (picked?.code ?? ctx.branch.code),
    };
  };
  const sp = new URL(request.url).searchParams;
  return exportCsv({
    module: "dashboard",
    request,
    filename: (ctx) => `overview-${branchOf(sp, ctx).code}`,
    build: async (ctx) => {
      const today = todayIST();
      const { f, name } = branchOf(sp, ctx);
      const range = overviewRange(f.period, today);
      // Only where the branch has two job lines; anything else exports everything, as the page shows it.
      const lines = jobProducts(ctx.branchProducts ?? []);
      const line = lines.length > 1 ? lines.find((l) => l === sp.get("line")) : undefined;
      const scope = { garageId: ctx.garage.id, branchIds: f.branchIds, product: line };
      const [h, series] = await Promise.all([headline(scope, range, today), revenueSeries(scope, today)]);
      const period = OVERVIEW_PERIOD_LABELS[f.period];
      return {
        csv: overviewCsv({ garage: ctx.garage.name, branch: name, period, line: line && productLabel(line), range, headline: h, series }),
        audit: { entityType: "dashboard", summary: `Exported the overview (${name}, ${period.toLowerCase()})` },
      };
    },
  });
}
