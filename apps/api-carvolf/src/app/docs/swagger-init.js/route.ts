import { apiDocsEnabled } from "@bms-carvolf/core/env";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/** GET /docs/swagger-init.js: starts Swagger UI on /docs (an external script, so the page's CSP needs no 'unsafe-inline' for scripts). */
const SCRIPT = `window.ui = SwaggerUIBundle({
  url: "/openapi.json",
  dom_id: "#swagger-ui",
  deepLinking: true,
  persistAuthorization: false,
  tryItOutEnabled: false,
  displayRequestDuration: true,
  docExpansion: "none",
  filter: true,
});
`;

async function get() {
  if (!apiDocsEnabled()) return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404, headers: { "cache-control": "private, no-store" } });
  return new Response(SCRIPT, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
}

export const GET = surfaceRoute(get);
