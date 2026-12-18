import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { deliveryTab } from "@bms-carvolf/core/features/delivery/api";
import { listDeliveries } from "@bms-carvolf/core/features/delivery/queries";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";

/**
 * GET /api/v1/deliveries?tab=gate_pass_issued|ready|all&page=&size=
 * Vehicles at Ready for Delivery with the bill cleared, at the chosen branch, as on the web's
 * Delivery list. No search here: a search would put names and plates in the URL.
 */
export const GET = apiRoute(async (request) => {
  const ctx = await assertCan("delivery", "view");
  const url = new URL(request.url);
  const { q: _q, ...params } = parseListParams(Object.fromEntries(url.searchParams));
  void _q;
  const { rows, total, counts } = await listDeliveries(ctx, params, deliveryTab(url));
  return ok({ rows, total, counts, page: params.page, size: params.size });
});
