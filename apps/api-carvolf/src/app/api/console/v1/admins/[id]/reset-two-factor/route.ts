import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { resetAdminMfa } from "@bms-carvolf/core/features/platform/admins/actions";
import { adminIdOf } from "../admin-id";

/**
 * POST /api/console/v1/admins/{id}/reset-two-factor with { reason }: clear someone's authenticator and backup codes
 * (a lost phone) and sign them out of the console; they set it up again at their next sign-in. A reason of 5 to 500
 * characters is required and logged. Never on one's own account. Super Admin only.
 */
export const POST = consoleRoute<{ id: string }>({ area: "admins", superAdmin: true }, async (request, _ctx, route) => {
  const id = await adminIdOf(route.params);
  const body = await readJson(request);
  return fromAction(await resetAdminMfa(id, { reason: typeof body.reason === "string" ? body.reason : "" }));
});
