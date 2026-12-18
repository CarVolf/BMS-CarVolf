import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deletePlanAction, savePlanAction } from "@bms-carvolf/core/features/platform/plans/actions";
import type { PlanInput } from "@bms-carvolf/core/features/platform/plans/schemas";

const idOf = async (params: Promise<{ id: string }>) => {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "This plan no longer exists.");
  return id;
};

/**
 * PUT /api/console/v1/plans/{id}: edit a plan through the web's own action. Left out, addonIds keeps the plan's
 * add-ons. A code garages have used can't change (422 on code). Super Admin only.
 */
export const PUT = consoleRoute<{ id: string }>({ area: "plans", superAdmin: true }, async (request, _ctx, route) => {
  const id = await idOf(route.params);
  return fromAction(await savePlanAction(id, (await readJson(request)) as PlanInput));
});

/**
 * DELETE /api/console/v1/plans/{id}: a plan garages are on is refused (409); one they used before is archived, so
 * their past subscriptions still show it. Super Admin only.
 */
export const DELETE = consoleRoute<{ id: string }>({ area: "plans", superAdmin: true }, async (_request, _ctx, route) => {
  return fromAction(await deletePlanAction(await idOf(route.params)));
});
