import { apiRoute, fromAction } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { removeLine } from "@bms-carvolf/core/features/job-sheets/actions";

/** DELETE /api/v1/job-cards/{id}/lines/{lineId}: through the web's removeLine (a reserved part goes back to stock). */
export const DELETE = apiRoute<{ id: string; lineId: string }>(async (_request, _session, route) => {
  await assertCan("job_sheets", "edit");
  const { id, lineId } = await route.params;
  return fromAction(await removeLine(idFromPath(id), idFromPath(lineId, "That line is no longer on the job card.")));
});
