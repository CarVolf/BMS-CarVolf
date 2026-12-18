import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { apiRoute, ApiError, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { can } from "@bms-carvolf/authorization/access";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { getJobSummary } from "@bms-carvolf/core/features/jobs/queries";
import { CLOSED_STAGES } from "@bms-carvolf/core/features/jobs/service";
import { lineCatalogue } from "@bms-carvolf/core/features/estimates/queries";

/**
 * GET /api/v1/options/estimate?jobId=: the line catalogue Create Estimate offers for that job:
 * active services (pre-tax price) and active parts with stock available at the job's branch.
 * `canSend` says whether the person may Save & Send (estimates/edit) or only save a draft.
 */
export const GET = apiRoute(async (request) => {
  const ctx = await assertCan("estimates", "create");
  const jobId = idFromPath(new URL(request.url).searchParams.get("jobId") ?? undefined, "This job no longer exists.");
  const job = await getJobSummary(ctx.garage.id, jobId);
  if (!job) throw new ApiError(404, "not_found", "This job no longer exists.");
  if (CLOSED_STAGES.includes(job.stage)) throw new ApiError(409, "rejected", `${job.jobNumber} is closed. Choose an open job.`);
  const catalogue = await lineCatalogue(ctx.garage.id, job.branchId);
  return ok({
    job: { id: job.id, jobNumber: job.jobNumber },
    services: catalogue.services
      .filter((s) => s.isActive)
      .map((s) => ({ id: s.id, name: s.name, category: s.category, minutes: s.minutes, unitPrice: s.unitPrice, taxRate: s.taxRate })),
    parts: catalogue.parts
      .filter((p) => p.isActive)
      .map((p) => ({ id: p.id, partNumber: p.partNumber, name: p.name, brand: p.brand, unit: p.unit, unitPrice: p.sellingPrice, taxRate: p.taxRate, available: p.available, inStock: p.inStock })),
    // false: the garage doesn't count stock; `available` is "0", show inStock only.
    trackQuantity: catalogue.parts[0]?.trackQuantity ?? (await getInventorySettings(ctx.garage.id)).trackQuantity,
    canSend: can(ctx.access, "estimates", "edit"),
  });
});
