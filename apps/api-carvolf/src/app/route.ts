import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/**
 * GET /: a small JSON answer so opening the API's domain in a browser doesn't show Next's 404 page.
 * Every real endpoint lives under /api. No database call, configuration or version here: uptime
 * checks use /api/health.
 */
async function get() {
  return Response.json(
    { service: "api-carvolf", status: "ok", health: "/api/health" },
    { headers: { "cache-control": "no-store" } },
  );
}

export const GET = surfaceRoute(get);
