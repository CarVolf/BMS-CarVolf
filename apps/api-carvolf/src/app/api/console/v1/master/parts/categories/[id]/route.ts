import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deletePartCategory, savePartCategory } from "@bms-carvolf/core/features/platform/masters/parts-actions";
import type { PartCategoryInput } from "@bms-carvolf/core/features/platform/masters/schemas";

const idOf = async (params: Promise<{ id: string }>) => {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That part category doesn't exist.");
  return id;
};

/** PUT /api/console/v1/master/parts/categories/{id}: edit a part category, through the web's own action. */
export const PUT = consoleRoute<{ id: string }>({ area: "parts_master" }, async (request, _ctx, route) => {
  const id = await idOf(route.params);
  return fromAction(await savePartCategory(id, (await readJson(request)) as PartCategoryInput));
});

/**
 * DELETE /api/console/v1/master/parts/categories/{id}: Super Admin only, as the RBAC matrix says (the web's action asks
 * only for the area unless forced). A category garages file parts under is refused (409); force delete stays on the web.
 */
export const DELETE = consoleRoute<{ id: string }>({ area: "parts_master", superAdmin: true }, async (_request, _ctx, route) => {
  return fromAction(await deletePartCategory(await idOf(route.params)));
});
