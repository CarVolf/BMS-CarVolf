import { headers } from "next/headers";
import { ok, apiRoute } from "@bms-carvolf/core/server/api/handler";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { withoutCookies } from "@bms-carvolf/core/server/auth/bearer";

/** POST /api/v1/auth/sign-out: ends this token's session (audited as sign_out in auth.ts). */
export const POST = apiRoute(async () => {
  await auth.api.signOut({ headers: withoutCookies(await headers()) });
  return ok(null, { message: "Signed out." });
});
