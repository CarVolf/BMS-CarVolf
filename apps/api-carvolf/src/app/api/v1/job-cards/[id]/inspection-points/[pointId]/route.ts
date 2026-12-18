import { apiRoute, fromAction } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { removeInspectionPoint } from "@bms-carvolf/core/features/job-sheets/actions";

/** DELETE /api/v1/job-cards/{id}/inspection-points/{pointId}: through the web's removeInspectionPoint (its photo is deleted too). */
export const DELETE = apiRoute<{ id: string; pointId: string }>(async (_request, _session, route) => {
  await assertCan("job_sheets", "edit");
  const { id, pointId } = await route.params;
  return fromAction(await removeInspectionPoint(idFromPath(id), idFromPath(pointId, "That inspection point no longer exists.")));
});
