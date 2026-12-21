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

function sentryOrigin(dsn: string | undefined): string | null {
  try {
    return dsn ? new URL(dsn).origin : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(opts: { dev: boolean; https: boolean; sentryDsn?: string }): string {
  const sentry = sentryOrigin(opts.sentryDsn);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Dev only: React rebuilds server error stacks with eval; Fast Refresh uses a websocket.
    "script-src": ["'self'", "'unsafe-inline'", ...(opts.dev ? ["'unsafe-eval'"] : [])],
    // Inline style attributes come from Recharts, Base UI positioning and next/font.
    "style-src": ["'self'", "'unsafe-inline'"],
    // data: for QR codes and chart exports; blob: for downloads and previews; Vercel Blob for
    // uploaded logos and covers (src/server/storage.ts).
    "img-src": ["'self'", "data:", "blob:", "https://*.public.blob.vercel-storage.com"],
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

export function securityHeaders(opts: { dev: boolean; prod: boolean; https: boolean; sentryDsn?: string }): { key: string; value: string }[] {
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

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Workspace packages ship TypeScript source; Next compiles them with the app.
  transpilePackages: ["@bms-carvolf/authorization", "@bms-carvolf/config", "@bms-carvolf/core", "@bms-carvolf/database", "@bms-carvolf/ui", "@bms-carvolf/utils"],
  experimental: {
    // Logo and cover uploads go through server actions (covers up to 3 MB, under Vercel's 4.5 MB body limit).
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
  // Platform Branding moved from Master DB to Settings; keep old links and bookmarks working.
  async redirects() {
    return [{ source: "/admin/branding", destination: "/admin/settings/branding", permanent: true }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({ dev: isDev, prod: isProd, https, sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN }),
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
