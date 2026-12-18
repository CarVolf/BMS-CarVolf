import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { saveState } from "@bms-carvolf/core/features/platform/masters/location-actions";
import { statePicker } from "@bms-carvolf/core/features/platform/masters/location-queries";
import type { StateInput } from "@bms-carvolf/core/features/platform/masters/schemas";

/** GET /api/console/v1/master/locations/states: every state, id and name, for the city form's picker. */
export const GET = consoleRoute({ area: "locations" }, async () => ok({ items: await statePicker() }));

/**
 * POST /api/console/v1/master/locations/states with { name, code, gstCode, isUnionTerritory }: add a state or union
 * territory through the web's own action (its schema checks every field).
 */
export const POST = consoleRoute({ area: "locations" }, async (request) => {
  return fromAction(await saveState(null, (await readJson(request)) as StateInput), 201);
});
