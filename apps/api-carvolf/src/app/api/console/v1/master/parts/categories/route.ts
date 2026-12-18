import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { savePartCategory } from "@bms-carvolf/core/features/platform/masters/parts-actions";
import type { PartCategoryInput } from "@bms-carvolf/core/features/platform/masters/schemas";

/**
 * POST /api/console/v1/master/parts/categories with { name, hsnCode, defaultTaxRate }: add a part category through the
 * web's own action (its schema checks every field). `defaultTaxRate` is a string of basis points ("1800" is 18%).
 */
export const POST = consoleRoute({ area: "parts_master" }, async (request) => {
  return fromAction(await savePartCategory(null, (await readJson(request)) as PartCategoryInput), 201);
});
