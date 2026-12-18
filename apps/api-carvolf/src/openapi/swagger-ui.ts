/**
 * Swagger UI for /docs, pinned to one swagger-ui-dist release with Subresource Integrity hashes
 * (sha384 of the exact files on jsDelivr, computed 17 Dec 2026). To upgrade: change the version,
 * download both files, and replace each hash with `openssl dgst -sha384 -binary <file> | openssl base64 -A`.
 */
const VERSION = "5.36.0";
const BASE = `https://cdn.jsdelivr.net/npm/swagger-ui-dist@${VERSION}`;

export const SWAGGER_UI = {
  origin: "https://cdn.jsdelivr.net",
  css: { url: `${BASE}/swagger-ui.css`, integrity: "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc" },
  js: { url: `${BASE}/swagger-ui-bundle.js`, integrity: "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+" },
} as const;
