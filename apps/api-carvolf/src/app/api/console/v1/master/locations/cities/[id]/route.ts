import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deleteCity, saveCity } from "@bms-carvolf/core/features/platform/masters/location-actions";
import type { CityInput } from "@bms-carvolf/core/features/platform/masters/schemas";

const idOf = async (params: Promise<{ id: string }>) => {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That city doesn't exist.");
  return id;
};

/** PUT /api/console/v1/master/locations/cities/{id}: edit a city, through the web's own action. */
export const PUT = consoleRoute<{ id: string }>({ area: "locations" }, async (request, _ctx, route) => {
  const id = await idOf(route.params);
  return fromAction(await saveCity(id, (await readJson(request)) as CityInput));
});

/** DELETE /api/console/v1/master/locations/cities/{id}: Super Admin only, as the RBAC matrix says. A city in use is refused (409). */
export const DELETE = consoleRoute<{ id: string }>({ area: "locations", superAdmin: true }, async (_request, _ctx, route) => {
  return fromAction(await deleteCity(await idOf(route.params)));
});
