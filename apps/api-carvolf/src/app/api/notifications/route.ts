import { assertGarage, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { limitByUser, RATE_LIMITS, tooManyResponse } from "@bms-carvolf/core/server/rate-limit";
import { bellSummary } from "@bms-carvolf/core/features/notifications/bell";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/** GET /api/notifications: the signed-in person's unread count. Never cached. */
async function get() {
  try {
    const ctx = await assertGarage();
    const limited = await limitByUser("notifications", ctx.user.id, RATE_LIMITS.notificationsUser);
    if (!limited.allowed) return tooManyResponse(limited, "requests");
    return Response.json(await bellSummary(ctx), { headers: { "cache-control": "private, no-store" } });
  } catch (err) {
    if (err instanceof ForbiddenError) return Response.json({ error: err.message }, { status: 403 });
    throw err;
  }
}

export const GET = surfaceRoute(get);
