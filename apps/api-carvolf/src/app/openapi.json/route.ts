import { apiDocsEnabled } from "@bms-carvolf/core/env";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";
import { buildOpenApiDocument } from "@/openapi";

/**
 * GET /openapi.json: this API's OpenAPI 3.1 document (src/openapi). Off (404, same body as any
 * unknown path) unless API_DOCS_ENABLED=true or in development: it lists every endpoint, console
 * admin ones included. No database call, no configuration, no secrets.
 */
async function get() {
  if (!apiDocsEnabled()) return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404, headers: { "cache-control": "private, no-store" } });
  return Response.json(buildOpenApiDocument(), { headers: { "cache-control": "no-store" } });
}

export const GET = surfaceRoute(get);
