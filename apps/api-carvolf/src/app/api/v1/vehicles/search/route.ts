import { apiRoute, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { searchText } from "@bms-carvolf/core/server/api/forms";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { VEHICLE_SORT } from "@bms-carvolf/core/features/vehicles/queries";
import { vehicleFilters, vehiclesPage } from "@bms-carvolf/core/features/vehicles/api-views";

/**
 * POST /api/v1/vehicles/search with { "q": "…", "status"?, "fuel"?, "sort"?, "page"?, "size"? }: the
 * Vehicles list searched as the web's (registration, make and model, owner name, owner mobile from
 * 4 digits), in the same answer as GET /api/v1/vehicles. vehicles/view.
 */
export const POST = apiRoute(async (request) => {
  await assertCan("vehicles", "view");
  const body = await readJson(request);
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : undefined);
  const params = parseListParams({ q: searchText(body), sort: text(body.sort), page: text(body.page), size: text(body.size) }, VEHICLE_SORT);
  return ok(await vehiclesPage(params, vehicleFilters(body)));
});
