import { headers } from "next/headers";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { withoutCookies } from "@bms-carvolf/core/server/auth/bearer";

/** POST /api/console/v1/auth/sign-out: ends this token's session only (audited as sign_out in auth.ts). */
// Not a console_api_write: sign-out changes no console data and is already recorded as sign_out.
export const POST = consoleRoute({ area: null, read: true }, async () => {
  await auth.api.signOut({ headers: withoutCookies(await headers()) });
  return ok(null, { message: "Signed out." });
});
