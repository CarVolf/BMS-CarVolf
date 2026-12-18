import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { session as sessionTable } from "@bms-carvolf/database/schema";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { sessionTimes } from "@bms-carvolf/core/server/api/console-auth";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { withoutCookies } from "@bms-carvolf/core/server/auth/bearer";
import { db } from "@bms-carvolf/core/server/db";

/**
 * GET /api/console/v1/me: the signed-in console admin, their role and areas, and when this session
 * ends (idle and absolute), so the app can warn before the 12-hour cut. The app shows only these
 * areas and hides Super Admin actions for Admins; the server still checks every call.
 */
export const GET = consoleRoute({ area: null }, async (_request, ctx) => {
  const current = await auth.api.getSession({ headers: withoutCookies(await headers()) });
  const [row] = current
    ? await db.select({ expiresAt: sessionTable.expiresAt, createdAt: sessionTable.createdAt }).from(sessionTable).where(eq(sessionTable.id, current.session.id))
    : [];
  return ok({
    user: ctx.user,
    platform: { role: ctx.platform.role, areas: ctx.platform.areas },
    session: row ? sessionTimes(row) : null,
  });
});
