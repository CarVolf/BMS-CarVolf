import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

/*
 * CarVolf-API: route handlers only, no pages. It answers JSON (and a few redirects and file
 * downloads), so the Content Security Policy allows nothing at all. The web apps forward /api/* here
 * (their next.config.ts rewrites), so a browser sees these responses on the web app's own origin.
 */

const isProd = process.env.NODE_ENV === "production";
const https = (process.env.BETTER_AUTH_URL ?? "").startsWith("https://");

export function apiSecurityHeaders(opts: { prod: boolean; https: boolean }): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "no-referrer" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-site" },
    // HSTS only from a production HTTPS origin; a local `next start` on http must stay reachable.
    ...(opts.prod && opts.https ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
  ];
}

/**
 * The one HTML page (/docs, Swagger UI): scripts and styles from jsDelivr (pinned and
 * integrity-checked, src/openapi/swagger-ui.ts) plus this origin's init script and spec. Inline
 * styles are allowed because Swagger UI sets style attributes; inline scripts are not.
 */
export const DOCS_CSP =
  "default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; style-src https://cdn.jsdelivr.net 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const nextConfig: NextConfig = {
  // Core's cached readers use "use cache" (packages/core/src/server/reference-cache.ts).
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Workspace packages ship TypeScript source; Next compiles them with the app.
  transpilePackages: ["@bms-carvolf/authorization", "@bms-carvolf/config", "@bms-carvolf/core", "@bms-carvolf/database", "@bms-carvolf/utils"],
  async headers() {
    return [
      { source: "/:path*", headers: apiSecurityHeaders({ prod: isProd, https }) },
      // Later entries override earlier ones for the same key (Next headers docs).
      { source: "/docs", headers: [{ key: "Content-Security-Policy", value: DOCS_CSP }] },
    ];
  },
};

// Same Sentry wrapping as apps/garage: only when a DSN is configured; source maps upload only with SENTRY_AUTH_TOKEN.
const sentryConfigured = Boolean(process.env.SENTRY_DSN);
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default sentryConfigured
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      silent: !process.env.CI,
      telemetry: false,
      sourcemaps: { disable: !uploadSourceMaps },
      release: { create: uploadSourceMaps },
    })
  : nextConfig;
