import { apiDocsEnabled } from "@bms-carvolf/core/env";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";
import { SWAGGER_UI } from "@/openapi/swagger-ui";

/**
 * GET /docs: Swagger UI over /openapi.json. Same switch as the spec (API_DOCS_ENABLED, or
 * development). Swagger UI comes from jsDelivr pinned to one version with Subresource Integrity;
 * its start-up script is /docs/swagger-init.js on this origin, so the page needs no inline script.
 * The page's own CSP is set in next.config.ts (docsSecurityHeaders): every other path keeps
 * default-src 'none'.
 */
async function get() {
  if (!apiDocsEnabled()) return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404, headers: { "cache-control": "private, no-store" } });
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>CarVolf-API · Swagger</title>
<link rel="stylesheet" href="${SWAGGER_UI.css.url}" integrity="${SWAGGER_UI.css.integrity}" crossorigin="anonymous">
</head>
<body>
<div id="swagger-ui"></div>
<script src="${SWAGGER_UI.js.url}" integrity="${SWAGGER_UI.js.integrity}" crossorigin="anonymous"></script>
<script src="/docs/swagger-init.js"></script>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export const GET = surfaceRoute(get);
