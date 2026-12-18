import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { saveAddonAction } from "@bms-carvolf/core/features/platform/plans/actions";
import type { AddonInput } from "@bms-carvolf/core/features/platform/plans/schemas";

/**
 * POST /api/console/v1/plans/addons with { code, name, unit, price, isActive } (price in rupees, as text): add an
 * add-on through the web's own action. Super Admin only.
 */
export const POST = consoleRoute({ area: "plans", superAdmin: true }, async (request) => {
  return fromAction(await saveAddonAction(null, (await readJson(request)) as AddonInput), 201);
});
