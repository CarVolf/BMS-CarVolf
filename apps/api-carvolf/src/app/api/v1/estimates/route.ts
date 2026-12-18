import { apiRoute, ApiError, readJson } from "@bms-carvolf/core/server/api/handler";
import { createdFrom, overDefaults } from "@bms-carvolf/core/server/api/forms";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { saveEstimate } from "@bms-carvolf/core/features/estimates/actions";
import type { EstimateInput } from "@bms-carvolf/core/features/estimates/schemas";

const BLANK: EstimateInput = { services: [], parts: [], charges: [], discountMode: "amount", discountValue: "", withGst: true, notes: "", intent: "draft" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/v1/estimates with { jobId, services, parts, charges, discountMode, discountValue, withGst,
 * notes, intent: "draft" | "send" }: a new estimate for an open job, through the web's saveEstimate
 * (estimates/create; "send" also needs estimates/edit). 201 { id, number, revised }.
 */
export const POST = apiRoute(async (request) => {
  await assertCan("estimates", "create");
  const body = await readJson(request);
  if (typeof body.jobId !== "string" || !UUID.test(body.jobId)) throw new ApiError(422, "validation_failed", "Choose the job to quote for.", { jobId: ["Choose an open job."] });
  return createdFrom(await saveEstimate({ jobId: body.jobId }, overDefaults(BLANK, body)));
});
