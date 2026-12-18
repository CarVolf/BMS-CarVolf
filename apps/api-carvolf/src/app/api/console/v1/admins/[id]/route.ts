import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { updateAdminAccess } from "@bms-carvolf/core/features/platform/admins/actions";
import type { UpdateAdminAccessInput } from "@bms-carvolf/core/features/platform/admins/schemas";
import { adminIdOf } from "./admin-id";

/**
 * PATCH /api/console/v1/admins/{id} with { role, areas, platformRoleId }: change an admin's console access. Their name
 * and personal details stay as they are. Nobody changes their own role, and one active Super Admin must remain.
 * Super Admin only.
 */
export const PATCH = consoleRoute<{ id: string }>({ area: "admins", superAdmin: true }, async (request, _ctx, route) => {
  const id = await adminIdOf(route.params);
  return fromAction(await updateAdminAccess(id, (await readJson(request)) as UpdateAdminAccessInput));
});
