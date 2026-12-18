import { apiRoute, ApiError, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { getBillingCustomer } from "@bms-carvolf/core/features/invoices/actions";

/** GET /api/v1/invoices/customers/{id}: the picked customer's GSTIN, state and vehicles, for a counter sale (invoices/create). */
export const GET = apiRoute<{ id: string }>(async (_request, _ctx, route) => {
  await assertCan("invoices", "create");
  const result = await getBillingCustomer(idFromPath((await route.params).id, "Customer not found."));
  if (!result.ok) throw new ApiError(404, "not_found", result.message);
  return ok(result.data);
});
