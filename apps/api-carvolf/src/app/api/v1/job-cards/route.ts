import { apiRoute, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { createdFrom, overDefaults } from "@bms-carvolf/core/server/api/forms";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { listFilters } from "@bms-carvolf/core/features/job-sheets/api";
import { createServiceOrder } from "@bms-carvolf/core/features/job-sheets/actions";
import type { CreateServiceOrderInput } from "@bms-carvolf/core/features/job-sheets/create-schema";
import { listJobSheets } from "@bms-carvolf/core/features/job-sheets/queries";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";

/**
 * GET /api/v1/job-cards?tab=in_progress|awaiting_parts|awaiting_qc|all&assigned=me&q=&page=&size=
 * Open job cards at the chosen branch, newest activity first, as on the web's Job Cards list.
 */
export const GET = apiRoute(async (request) => {
  const ctx = await assertCan("job_sheets", "view");
  const url = new URL(request.url);
  const params = parseListParams(Object.fromEntries(url.searchParams));
  const { rows, total, tabCounts } = await listJobSheets(params, listFilters(url), ctx);
  return ok({ rows, total, tabCounts, page: params.page, size: params.size });
});

/** Create Job Card's fields the app may leave out: no lines, no discount, with GST. */
const BLANK: CreateServiceOrderInput = {
  vehicleId: "",
  odometerIn: "",
  source: "walk_in",
  complaint: "",
  advisorStaffId: "",
  engineerStaffId: "",
  expectedDate: "",
  allowSecondOpenJob: false,
  services: [],
  parts: [],
  charges: [],
  discountMode: "amount",
  discountValue: "",
  withGst: true,
  notes: "",
};

/**
 * POST /api/v1/job-cards: Create Job Card, through the web's createServiceOrder (job_sheets/create).
 * Opens the visit (Job ID) and its Job Card at the chosen branch with the services, parts and
 * charges sent (the web's create form fields: services, parts, charges, discountMode,
 * discountValue, withGst, notes; amounts as rupee strings). Inventory parts reserve stock, as on
 * the web. 201 { id, number, jobNumber }. When the vehicle already has an open job the answer is
 * 200 { openJob: { jobNumber } } and nothing is created; send again with allowSecondOpenJob: true
 * once the person confirms.
 */
export const POST = apiRoute(async (request) => {
  await assertCan("job_sheets", "create");
  const result = await createServiceOrder(overDefaults(BLANK, await readJson(request)));
  if (result.ok && result.data && "openJob" in result.data) return ok(result.data);
  return createdFrom(result);
});
