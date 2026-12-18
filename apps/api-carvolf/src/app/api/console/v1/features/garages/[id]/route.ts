import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { applyModuleStateAction } from "@bms-carvolf/core/features/platform/features/actions";
import { changeOf } from "@/app/api/console/v1/features/change";
import { garageFeatures } from "@bms-carvolf/core/features/platform/features/queries";

/** GET /api/console/v1/features/garages/{id}: one garage's modules: plan default, override and the effect. */
export const GET = consoleRoute<{ id: string }>({ area: "features" }, async (_request, _ctx, route) => {
  const { id } = await route.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That garage doesn't exist.");
  const data = await garageFeatures(id);
  if (!data) throw new ApiError(404, "not_found", "That garage doesn't exist.");
  return ok({
    garage: data.garage,
    plan: data.plan,
    modules: data.rows.map((r) => ({
      key: r.key,
      label: r.label,
      alwaysOn: r.alwaysOn,
      planDefault: r.planDefault,
      // Who changed it stays on the web; the phone shows what and why.
      override: r.override ? { enabled: r.override.enabled, reason: r.override.reason, updatedAt: r.override.updatedAt.toISOString() } : null,
      effective: r.effective,
    })),
  });
});

/**
 * POST /api/console/v1/features/garages/{id} with { moduleKeys, target: "on" | "off" | "plan", reason? }: switch
 * modules on or off for this garage, or back to its plan, through the web's own action. On and off need a reason,
 * saved in the garage's activity log.
 */
export const POST = consoleRoute<{ id: string }>({ area: "features" }, async (request, _ctx, route) => {
  const { id } = await route.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That garage doesn't exist.");
  return fromAction(await applyModuleStateAction({ garageId: id, ...changeOf(await readJson(request)) }));
});
