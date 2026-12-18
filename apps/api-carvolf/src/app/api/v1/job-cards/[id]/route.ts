import { apiRoute, ApiError, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath, jobCardDetail } from "@bms-carvolf/core/features/job-sheets/api";
import { getJobSheet } from "@bms-carvolf/core/features/job-sheets/queries";

/** GET /api/v1/job-cards/{id}: the workshop view of one job card, with the buttons that apply. */
export const GET = apiRoute<{ id: string }>(async (_request, _session, route) => {
  const ctx = await assertCan("job_sheets", "view");
  const sheet = await getJobSheet(idFromPath((await route.params).id));
  if (!sheet) throw new ApiError(404, "not_found", "This job card no longer exists.");
  return ok(jobCardDetail(sheet, ctx));
});
