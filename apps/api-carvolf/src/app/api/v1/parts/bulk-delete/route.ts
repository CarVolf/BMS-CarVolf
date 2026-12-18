import { apiRoute, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { deleteParts } from "@bms-carvolf/core/features/inventory/parts/actions";
import type { BulkDeleteInput } from "@bms-carvolf/core/features/inventory/parts/actions";

/** POST /api/v1/parts/bulk-delete; the existing action enforces inventory.delete. */
export const POST = apiRoute(async (request) => {
  const body = await readJson(request);
  return fromAction(await deleteParts(body as BulkDeleteInput));
});
