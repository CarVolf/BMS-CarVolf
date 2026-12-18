import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { rejectChangeRequestAction } from "@bms-carvolf/core/features/platform/approvals/actions";

/**
 * POST /api/console/v1/approvals/{id}/reject with { note }: reject a garage's change request; the current value
 * stays. The note is required (the garage sees it), through the web's own action.
 */
export const POST = consoleRoute<{ id: string }>({ area: "approvals" }, async (request, _ctx, route) => {
  const { id } = await route.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That request doesn't exist.");
  const body = await readJson(request);
  return fromAction(await rejectChangeRequestAction(id, { note: typeof body.note === "string" ? body.note : "" }));
});
