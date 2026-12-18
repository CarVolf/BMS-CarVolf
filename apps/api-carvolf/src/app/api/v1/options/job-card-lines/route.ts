import { apiRoute, ApiError, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { lineOptions, vehicleModelId } from "@bms-carvolf/core/features/job-sheets/api-options";
import { getJobSheet } from "@bms-carvolf/core/features/job-sheets/queries";

/**
 * GET /api/v1/options/job-card-lines?jobCardId=  (adding lines to a job card: job_sheets/edit)
 * GET /api/v1/options/job-card-lines?vehicleId=  (Create Job Card: job_sheets/create)
 * The services, parts (with available stock), charge kinds and GST rates the line picker offers:
 * at the job card's branch and cut to the parts that fit its car, or at the chosen branch and the
 * given vehicle's car for Create Job Card. Prices in paise before GST, taxRate in basis points.
 */
export const GET = apiRoute(async (request) => {
  const url = new URL(request.url);
  const jobCardId = url.searchParams.get("jobCardId");
  if (jobCardId !== null) {
    const ctx = await assertCan("job_sheets", "edit");
    const sheet = await getJobSheet(idFromPath(jobCardId));
    if (!sheet) throw new ApiError(404, "not_found", "This job card no longer exists.");
    const modelId = await vehicleModelId(ctx.garage.id, sheet.job.vehicle.id);
    return ok({ jobCard: { id: sheet.wo.id, number: sheet.wo.number }, ...(await lineOptions(ctx, sheet.job.branchId, modelId)) });
  }
  const ctx = await assertCan("job_sheets", "create");
  const vehicleId = url.searchParams.get("vehicleId");
  const modelId = vehicleId ? await vehicleModelId(ctx.garage.id, idFromPath(vehicleId, "This vehicle is no longer in your garage.")) : null;
  return ok(await lineOptions(ctx, ctx.branch.id, modelId));
});
