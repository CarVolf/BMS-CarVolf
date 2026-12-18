import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deleteState, saveState } from "@bms-carvolf/core/features/platform/masters/location-actions";
import type { StateInput } from "@bms-carvolf/core/features/platform/masters/schemas";

const idOf = async (params: Promise<{ id: string }>) => {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That state doesn't exist.");
  return id;
};

/** PUT /api/console/v1/master/locations/states/{id}: edit a state, through the web's own action. */
export const PUT = consoleRoute<{ id: string }>({ area: "locations" }, async (request, _ctx, route) => {
  const id = await idOf(route.params);
  return fromAction(await saveState(id, (await readJson(request)) as StateInput));
});

/**
 * DELETE /api/console/v1/master/locations/states/{id}: Super Admin only, as the RBAC matrix says (the web's action
 * asks only for the area unless forced). A state garages use is refused (409); force delete stays on the web.
 */
export const DELETE = consoleRoute<{ id: string }>({ area: "locations", superAdmin: true }, async (_request, _ctx, route) => {
  return fromAction(await deleteState(await idOf(route.params)));
});
