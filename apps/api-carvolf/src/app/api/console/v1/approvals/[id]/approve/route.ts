import { z } from "zod";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { approveChangeRequestAction } from "@bms-carvolf/core/features/platform/approvals/actions";

/**
 * POST /api/console/v1/approvals/{id}/approve with { note?, acknowledgeStale? }: approve a garage's change
 * request and apply it, through the web's own action (which checks the approvals area again). A request whose
 * current value changed since it was filed is refused with fieldErrors.stale until acknowledgeStale is sent, as
 * on the web. The supporting file stays on the web.
 */
export const POST = consoleRoute<{ id: string }>({ area: "approvals" }, async (request, _ctx, route) => {
  const { id } = await route.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That request doesn't exist.");
  const body = await readJson(request);
  return fromAction(
    await approveChangeRequestAction(id, {
      note: typeof body.note === "string" ? body.note : undefined,
      acknowledgeStale: body.acknowledgeStale === true,
    }),
  );
});
