import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { savePartBrand } from "@bms-carvolf/core/features/platform/masters/parts-actions";
import type { PartBrandInput } from "@bms-carvolf/core/features/platform/masters/schemas";

/** POST /api/console/v1/master/parts/brands with { name, isOem }: add a part brand through the web's own action. */
export const POST = consoleRoute({ area: "parts_master" }, async (request) => {
  return fromAction(await savePartBrand(null, (await readJson(request)) as PartBrandInput), 201);
});
