import { MODULES } from "@bms-carvolf/config/modules";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { applyModuleStateAction } from "@bms-carvolf/core/features/platform/features/actions";
import { changeOf } from "@/app/api/console/v1/features/change";
import { TOGGLEABLE, featureMatrix } from "@bms-carvolf/core/features/platform/features/queries";

/**
 * GET /api/console/v1/features: every switchable module, with how many garages have it on and how many have an
 * override, as the web's Features page shows them. Per-garage detail is /features/garages/{id}.
 */
export const GET = consoleRoute({ area: "features" }, async () => {
  const matrix = await featureMatrix();
  return ok({
    garages: matrix.garages.length,
    modules: TOGGLEABLE.map((key) => ({
      key,
      label: MODULES.find((m) => m.key === key)?.label ?? key,
      on: matrix.modules[key]?.on ?? 0,
      overridden: matrix.modules[key]?.overridden ?? 0,
    })),
  });
});

/**
 * POST /api/console/v1/features with { allGarages: true, moduleKeys, target: "on" | "off" | "plan", reason? }: switch
 * modules for every garage, as the web's Features page does. allGarages must be sent as true, so a request that
 * lost its garage id can never reach every garage.
 */
export const POST = consoleRoute({ area: "features" }, async (request) => {
  const body = await readJson(request);
  if (body.allGarages !== true) throw new ApiError(400, "invalid_request", "Send allGarages: true to change every garage, or use /features/garages/{id}.");
  return fromAction(await applyModuleStateAction({ garageId: null, ...changeOf(body) }));
});
