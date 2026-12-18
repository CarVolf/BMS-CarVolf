import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { adminFormOptions } from "@bms-carvolf/core/features/platform/admins/queries";

/** GET /api/console/v1/admins/options: the console roles (Console Settings → Roles) an Admin's access can follow. */
export const GET = consoleRoute({ area: "admins" }, async () => {
  const { roles } = await adminFormOptions();
  return ok({ roles });
});
