import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

/*
 * Security headers for every response.
 *
 * Content Security Policy without nonces. A nonce has to be minted per request, which forces
 * every page to render dynamically and is incompatible with partial prerendering (the static
 * shell's inline scripts can't carry it). This app relies on Cache Components + PPR, so the
 * policy allows inline scripts from our own origin ('unsafe-inline': Next streams the RSC
 * payload as inline <script> tags) but nothing remote: no third-party script hosts, no
 * plugins, no <base> rewriting, no form posts to other origins, no framing. connect-src is
 * our origin plus the Sentry ingest host when a browser DSN is configured.
 */

const isDev = process.env.NODE_ENV === "development";
const isProd = process.env.NODE_ENV === "production";

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(opts: { dev: boolean; https: boolean; sentryDsn?: string; garageAppUrl?: string }): string {
  const sentry = originOf(opts.sentryDsn);
  const garage = originOf(opts.garageAppUrl);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Dev only: React rebuilds server error stacks with eval; Fast Refresh uses a websocket.
    "script-src": ["'self'", "'unsafe-inline'", ...(opts.dev ? ["'unsafe-eval'"] : [])],
    // Inline style attributes come from Recharts, Base UI positioning and next/font.
    "style-src": ["'self'", "'unsafe-inline'"],
    // data: for QR codes and chart exports; blob: for downloads and previews; Vercel Blob for
    // uploaded logos and covers (src/server/storage.ts). The garage app's origin (console only,
    // GARAGE_APP_URL): emails load their pictures from there, and the console previews them.
    "img-src": ["'self'", "data:", "blob:", "https://*.public.blob.vercel-storage.com", ...(garage ? [garage] : [])],
    // next/font self-hosts Google Sans; nothing is fetched from Google at runtime.
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...(sentry ? [sentry] : []), ...(opts.dev ? ["ws:", "wss:"] : [])],
    "media-src": ["'self'", "blob:"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "frame-src": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const policy = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  if (opts.https) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

export function securityHeaders(opts: { dev: boolean; prod: boolean; https: boolean; sentryDsn?: string; garageAppUrl?: string }): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(opts) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Camera stays available to our own pages (the gate may scan QR codes); nothing else.
    { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    // HSTS only from a production HTTPS origin; a local `next start` on http must stay reachable.
    ...(opts.prod && opts.https ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
  ];
}

const https = (process.env.BETTER_AUTH_URL ?? "").startsWith("https://");

/*
 * Every /api/* endpoint lives in CarVolf-API (repository CarVolf/API-CarVolf). This app forwards /api/* there, so browsers
 * (sign-in, the notification bell, backups) and existing mobile builds keep using this origin and
 * its cookies. API_ORIGIN is the API deployment for this app's surface. Rewrites are fixed at build
 * time, so a production build without it fails rather than shipping an app whose /api/* is gone.
 */
// `next typegen` loads this config as a production build too, but only generates route types.
const isTypegen = process.argv.includes("typegen");

export function apiOrigin(source: Record<string, string | undefined> = process.env, prod = isProd && !isTypegen): string {
  const configured = source.API_ORIGIN?.trim();
  if (!configured) {
    if (prod) throw new Error("API_ORIGIN is not set: the API app's origin for this surface (e.g. https://api.carvolf.com). /api/* is forwarded there.");
    return "http://localhost:6003";
  }
  const url = new URL(configured);
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("API_ORIGIN must be an origin only, like https://api.carvolf.com.");
  if (prod && url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("API_ORIGIN must be https:// in production.");
  return url.origin;
}

/**
 * The path prefix /api/* is forwarded under, so CarVolf-API (one deployment for both apps) knows
 * whose request it is: /garage/api/... or /console/api/... (apiRequestRoute in
 * packages/authorization/src/surface.ts). Fixed at build time like API_ORIGIN, so a production build
 * needs APP_SURFACE too: without it the console's requests would reach the API as the garage's.
 * None for local development (APP_SURFACE unset or "all").
 */
export function apiForwardPrefix(source: Record<string, string | undefined> = process.env, prod = isProd && !isTypegen): string {
  const surface = source.APP_SURFACE?.trim();
  if (surface === "garage" || surface === "console") return `/${surface}`;
  if (prod) throw new Error("APP_SURFACE must be garage or console for a production build: /api/* is forwarded under it (next.config.ts).");
  return "";
}

/**
 * Downloads, uploads and files beside a page. They live in CarVolf-API too, at /api/files/<path>;
 * the page keeps its own address and this app forwards it. A new one is a route there and a line here.
 */
export const FILE_ROUTES = [
  "/admin/approvals/:id/file",
  "/admin/emails/attachments",
  "/admin/garages/export",
  "/admin/master/export/:kind",
  "/admin/master/inventory/template",
  "/attendance/leave/export",
  "/attendance/register/export",
  "/completed/export",
  "/customers/export",
  "/delivery/export",
  "/estimates/export",
  "/inventory/parts/export",
  "/inventory/purchase-orders/export",
  "/inventory/suppliers/export",
  "/invoices/export",
  "/job-sheets/export",
  "/overview/export",
  "/payments/export",
  "/qc/history/export",
  "/reports/:report/export",
  "/rwr/export",
  "/staff/export",
  "/vehicles/export",
] as const;

/** Everything this app forwards to CarVolf-API, under the surface's prefix. */
export function apiRewrites(origin: string, prefix: string) {
  return [
    { source: "/api/:path*", destination: `${origin}${prefix}/api/:path*` },
    ...FILE_ROUTES.map((path) => ({ source: path, destination: `${origin}${prefix}/api/files${path}` })),
  ];
}

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Workspace packages ship TypeScript source; Next compiles them with the app.
  transpilePackages: ["@bms-carvolf/authorization", "@bms-carvolf/config", "@bms-carvolf/core", "@bms-carvolf/database", "@bms-carvolf/ui", "@bms-carvolf/utils"],
  experimental: {
    // Image uploads go through server actions (up to 3 MB each, src/lib/images.ts; under Vercel's 4.5 MB body limit).
    serverActions: { bodySizeLimit: "4mb" },
    // Validate instant navigation only on segments that declare `export const instant`.
    // Module pages opt in as they are built with page-level Suspense boundaries.
    instantInsights: { validationLevel: "manual-warning" },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    // beforeFiles: forwarded before any page here could match (this app has no route handlers left).
    return { beforeFiles: apiRewrites(apiOrigin(), apiForwardPrefix()), afterFiles: [], fallback: [] };
  },
  // Platform Branding moved from Master DB to Settings; keep old links and bookmarks working.
  async redirects() {
    return [{ source: "/admin/branding", destination: "/admin/settings/branding", permanent: true }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({ dev: isDev, prod: isProd, https, sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN, garageAppUrl: process.env.GARAGE_APP_URL }),
      },
    ];
  },
};

/*
 * The Sentry build wrapper is applied only when a DSN is configured, so local builds and the
 * dev server are untouched. Source maps upload only with SENTRY_AUTH_TOKEN (plus SENTRY_ORG and
 * SENTRY_PROJECT); without it the wrapper never contacts Sentry at build time.
 */
const sentryConfigured = Boolean(process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN);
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
