import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deleteAddonAction, saveAddonAction } from "@bms-carvolf/core/features/platform/plans/actions";
import type { AddonInput } from "@bms-carvolf/core/features/platform/plans/schemas";

const idOf = async (params: Promise<{ id: string }>) => {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "This add-on no longer exists.");
  return id;
};

/** PUT /api/console/v1/plans/addons/{id}: edit an add-on. A code garages have bought can't change. Super Admin only. */
export const PUT = consoleRoute<{ id: string }>({ area: "plans", superAdmin: true }, async (request, _ctx, route) => {
  const id = await idOf(route.params);
  return fromAction(await saveAddonAction(id, (await readJson(request)) as AddonInput));
});

/** DELETE /api/console/v1/plans/addons/{id}: one garages have bought is refused (409); mark it inactive instead. Super Admin only. */
export const DELETE = consoleRoute<{ id: string }>({ area: "plans", superAdmin: true }, async (_request, _ctx, route) => {
  return fromAction(await deleteAddonAction(await idOf(route.params)));
});
