import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { openJobsForEstimate } from "@bms-carvolf/core/features/estimates/queries";

/**
 * GET /api/v1/estimates/open-jobs: Create Estimate's job picker: the chosen branch's open visits,
 * newest first. A job that already has an estimate carries its number; it's changed on the web.
 */
export const GET = apiRoute(async () => {
  // View first: the query's own guard (requireModule) would redirect, not refuse.
  await assertCan("estimates", "view");
  await assertCan("estimates", "create");
  const jobs = await openJobsForEstimate();
  return ok(
    jobs.map((j) => ({
      id: j.id,
      jobNumber: j.jobNumber,
      stage: j.stage,
      checkedInAt: new Date(j.checkedInAt).toISOString(),
      customerName: j.customerName,
      vehicle: j.vehicle,
      registrationNo: j.registrationNo,
      complaint: j.complaint,
      estimate: j.estimateId ? { id: j.estimateId, number: j.estimateNumber, version: j.estimateVersion } : null,
    })),
  );
});
