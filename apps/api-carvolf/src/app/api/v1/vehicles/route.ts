import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { VEHICLE_SORT } from "@bms-carvolf/core/features/vehicles/queries";
import { vehicleFilters, vehiclesPage } from "@bms-carvolf/core/features/vehicles/api-views";

/**
 * GET /api/v1/vehicles?status=in_workshop|active|inactive&fuel=&sort=registration|year|service|created.asc|desc&page=&size=
 * The web's Vehicles list (vehicles/view), garage-wide, newest first. No search here: owner names and
 * phone numbers go in a POST body (POST /api/v1/vehicles/search), never in a URL.
 */
export const GET = apiRoute(async (request) => {
  await assertCan("vehicles", "view");
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams);
  // A `q` in the URL is ignored: search only goes through POST /api/v1/vehicles/search.
  const listParams = { ...query };
  delete listParams.q;
  return ok(await vehiclesPage(parseListParams(listParams, VEHICLE_SORT), vehicleFilters(query)));
});
