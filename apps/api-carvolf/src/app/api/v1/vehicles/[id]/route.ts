import { ApiError, apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { vehicleView } from "@bms-carvolf/core/features/vehicles/api-views";

/** GET /api/v1/vehicles/{id}: the web's vehicle page (vehicles/view). 404 when the vehicle isn't in this garage. */
export const GET = apiRoute(async (_request, _ctx, route) => {
  await assertCan("vehicles", "view");
  const rawId = (await route.params).id;
  const id = Array.isArray(rawId) ? rawId[0] ?? "" : rawId;
  const view = await vehicleView(id);
  if (!view) throw new ApiError(404, "not_found", "This vehicle isn't in your garage.");
  return ok(view);
});
