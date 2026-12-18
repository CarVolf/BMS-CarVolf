import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { setGarageStatus } from "@bms-carvolf/core/features/platform/garages/actions";

/**
 * POST /api/console/v1/garages/{id}/status with { status: "active" | "inactive" | "suspended", reason? }:
 * activate, deactivate or suspend a garage, through the web's own action. Blocking a garage needs a reason,
 * which the garage team sees in its activity log.
 */
export const POST = consoleRoute<{ id: string }>({ area: "garages" }, async (request, _ctx, route) => {
  const { id } = await route.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That garage doesn't exist.");
  const body = await readJson(request);
  return fromAction(
    await setGarageStatus(id, {
      status: body.status as "active" | "inactive" | "suspended",
      reason: typeof body.reason === "string" ? body.reason : undefined,
    }),
  );
});
