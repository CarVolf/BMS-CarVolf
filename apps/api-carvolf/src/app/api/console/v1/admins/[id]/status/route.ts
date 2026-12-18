import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { setAdminStatus } from "@bms-carvolf/core/features/platform/admins/actions";
import { adminIdOf } from "../admin-id";

const schema = z.object({ status: z.enum(["active", "disabled"], "Choose active or disabled.") });

/**
 * POST /api/console/v1/admins/{id}/status with { status: "active" | "disabled" }. Disabling signs them out of the
 * console at once and closes any garage they had open in support mode; nobody disables themselves, and one active
 * Super Admin must remain. Re-enabling someone who never set a password puts them back to Invited, and the new link
 * is sent from the web. Super Admin only.
 */
export const POST = consoleRoute<{ id: string }>({ area: "admins", superAdmin: true }, async (request, _ctx, route) => {
  const id = await adminIdOf(route.params);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Choose active or disabled.", fieldErrorsFrom(parsed.error));
  return fromAction(await setAdminStatus(id, parsed.data.status));
});
