import { z } from "zod";
import type { Surface } from "@bms-carvolf/authorization/surface";
import { lazyObject } from "./lib/lazy";
import { currentSurface } from "./server/surface";

/**
 * Server-side environment. Import from server code only. Add new variables here so a
 * misconfigured deploy fails with one readable error naming every bad variable.
 *
 * Validated on first use, not at import: `next build` loads route modules to collect their
 * configuration, and the build has no runtime secrets. The first request that touches `env`
 * (directly, or through db or auth) validates everything and throws if anything is wrong.
 */

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.url(),
    /**
     * Optional least-privilege connection for the running app (role `carvolf_app`: read and write
     * rows, no DDL, audit tables append-only; docs/security/database-security.md). When set, the app
     * uses it instead of DATABASE_URL, which the Neon integration owns and which migrations
     * (DATABASE_URL_UNPOOLED) keep using as the owner.
     */
    DATABASE_APP_URL: optional.pipe(z.url().optional()),
    /** Connections per server instance. Keep small on Vercel (each function instance has its own pool); Neon's pooler fans in. */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    BETTER_AUTH_SECRET: z.string().min(32, "Generate with: openssl rand -base64 32"),
    /**
     * Signs links that one deployment makes and another checks (unsubscribe links in offer emails:
     * made by the console, opened on the garage app). Must be the same value in both deployments.
     * Optional: without it, BETTER_AUTH_SECRET signs them, which then must match across deployments.
     */
    LINK_SIGNING_SECRET: optional.pipe(z.string().min(32, "Generate with: openssl rand -base64 32").optional()),
    BETTER_AUTH_URL: z.url(),
    /** Comma-separated request headers that carry the client IP, set by your proxy (not the client). */
    TRUSTED_IP_HEADERS: optional,
    /** Error tracking. Sentry stays off unless a DSN is set and NODE_ENV is production. */
    SENTRY_DSN: optional.pipe(z.url().optional()),
    NEXT_PUBLIC_SENTRY_DSN: optional.pipe(z.url().optional()),
    SENTRY_ENVIRONMENT: optional,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: optional,
    SENTRY_TRACES_SAMPLE_RATE: optional.pipe(z.string().regex(/^(0(\.\d+)?|1(\.0+)?)$/, "A number from 0 to 1").optional()),
    /** Source-map upload at build time only; never needed at runtime. */
    SENTRY_AUTH_TOKEN: optional,
    SENTRY_ORG: optional,
    SENTRY_PROJECT: optional,
    // Vercel Blob store token for uploaded images (src/server/storage.ts). Linked by Vercel when the store is connected.
    BLOB_READ_WRITE_TOKEN: optional,
    /** Resend API key and sender ("CarVolf <no-reply@carvolf.com>") for transactional email. Both or neither. */
    RESEND_API_KEY: optional,
    EMAIL_FROM: optional,
    /** Vercel Cron sends it as a Bearer token; cron routes refuse every call without it. */
    CRON_SECRET: optional,
    /**
     * Which app this deployment serves: garage, console, or all (local development and tests).
     * See src/lib/surface.ts. Production must choose garage or console.
     */
    APP_SURFACE: optional.pipe(z.enum(["garage", "console", "all", "api"]).optional()),
    /**
     * CarVolf-API only (APP_SURFACE=api, both surfaces in one deployment): the console's own
     * BETTER_AUTH_SECRET (a copy of the console web deployment's) and the console web app's origin.
     * BETTER_AUTH_SECRET and BETTER_AUTH_URL are then the garage web app's.
     */
    CONSOLE_BETTER_AUTH_SECRET: optional.pipe(z.string().min(32, "Copy the console web deployment's BETTER_AUTH_SECRET").optional()),
    CONSOLE_APP_URL: optional.pipe(z.url().optional()),
    /**
     * The garage app's public address, for links the console creates for garages (owner invites,
     * vehicle QR, gate pass). Required on the console deployment; defaults to BETTER_AUTH_URL elsewhere.
     */
    GARAGE_APP_URL: optional.pipe(z.url().optional()),
    /**
     * Turns on the mobile app's API (/api/v1, docs/architecture/mobile-api-v1.md). Off unless "true":
     * every /api/v1 route answers 404, which is also the rollback.
     */
    MOBILE_API_ENABLED: optional.pipe(z.enum(["true", "false"], { message: 'Use "true" or "false".' }).optional()),
    /**
     * Turns on the CarVolf Console app's API (/api/console/v1, docs/architecture/console-mobile-api.md)
     * and, on the console, bearer tokens. Off unless "true": every route answers 404 and the console
     * stays cookie-only, which is also the rollback.
     */
    CONSOLE_API_ENABLED: optional.pipe(z.enum(["true", "false"], { message: 'Use "true" or "false".' }).optional()),
    /**
     * Serves CarVolf-API's OpenAPI spec (/openapi.json) and Swagger UI (/docs). Off unless "true" in
     * production, because the spec lists every endpoint, console admin ones included; always on in
     * `next dev`.
     */
    API_DOCS_ENABLED: optional.pipe(z.enum(["true", "false"], { message: 'Use "true" or "false".' }).optional()),
    /**
     * The console's customer directory (Directory: every garage's vehicles and customers, Super Admin
     * only). Off unless "true", in every environment: turn it on in production only once the DPDP and
     * privacy-policy review has signed it off.
     */
    CONSOLE_DIRECTORY_ENABLED: optional.pipe(z.enum(["true", "false"], { message: 'Use "true" or "false".' }).optional()),
    /**
     * Garage backups (docs/architecture/garage-backup-and-caching.md). 32 random bytes, base64
     * (openssl rand -base64 32). Encrypts backup files and Google Drive tokens. Losing it makes every
     * backup unreadable: keep a copy outside Vercel. Without it, backups are switched off.
     */
    BACKUP_ENCRYPTION_KEY: optional.pipe(z.base64().refine((v) => Buffer.from(v, "base64").length === 32, "Must be 32 bytes, base64. Generate with: openssl rand -base64 32").optional()),
    /** The key BACKUP_ENCRYPTION_KEY replaced, while old backups still need it. Same format. */
    BACKUP_ENCRYPTION_KEY_PREVIOUS: optional.pipe(z.base64().refine((v) => Buffer.from(v, "base64").length === 32, "Must be 32 bytes, base64").optional()),
    /** Google OAuth client for saving backups to Google Drive (drive.file scope). Both or neither; without them Drive is hidden. */
    GOOGLE_OAUTH_CLIENT_ID: optional,
    GOOGLE_OAUTH_CLIENT_SECRET: optional,
    // Development helpers, read here only so production can refuse them.
    DEV_LOGIN_AUTOFILL: optional,
    /** "true" signs in to the console without the one-time code under `next dev` (session-policy.ts). */
    DEV_SKIP_MFA: optional,
    SEED_DEMO_USERS: optional,
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV !== "production") return;
    const url = URL.canParse(e.BETTER_AUTH_URL) ? new URL(e.BETTER_AUTH_URL) : null;
    // A production build served on localhost (next build && next start) is a local smoke test.
    if (url && url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) {
      ctx.addIssue({ code: "custom", path: ["BETTER_AUTH_URL"], message: "Must be an https:// URL in production (session cookies are Secure)." });
    }
    if (/replace-me|change-me/i.test(e.BETTER_AUTH_SECRET)) {
      ctx.addIssue({ code: "custom", path: ["BETTER_AUTH_SECRET"], message: "Still the example value. Generate with: openssl rand -base64 32" });
    }
    if (e.APP_SURFACE !== "garage" && e.APP_SURFACE !== "console" && e.APP_SURFACE !== "api") {
      ctx.addIssue({ code: "custom", path: ["APP_SURFACE"], message: "Set garage (the garage app), console (the CarVolf console) or api (CarVolf-API) in production." });
    }
    if (e.APP_SURFACE === "console" && !e.GARAGE_APP_URL) {
      ctx.addIssue({ code: "custom", path: ["GARAGE_APP_URL"], message: "The console needs the garage app's address for garage links, e.g. https://garage.carvolf.com" });
    }
    if (e.APP_SURFACE === "api") {
      if (!e.CONSOLE_BETTER_AUTH_SECRET) ctx.addIssue({ code: "custom", path: ["CONSOLE_BETTER_AUTH_SECRET"], message: "CarVolf-API needs the console's BETTER_AUTH_SECRET (a copy of the console web deployment's)." });
      if (e.CONSOLE_BETTER_AUTH_SECRET && e.CONSOLE_BETTER_AUTH_SECRET === e.BETTER_AUTH_SECRET) ctx.addIssue({ code: "custom", path: ["CONSOLE_BETTER_AUTH_SECRET"], message: "Must differ from BETTER_AUTH_SECRET (the garage's)." });
      const consoleUrl = e.CONSOLE_APP_URL && URL.canParse(e.CONSOLE_APP_URL) ? new URL(e.CONSOLE_APP_URL) : null;
      if (!consoleUrl) ctx.addIssue({ code: "custom", path: ["CONSOLE_APP_URL"], message: "CarVolf-API needs the console web app's origin, e.g. https://volfconsole.carvolf.com" });
      else if (consoleUrl.protocol !== "https:" && !LOCAL_HOSTS.has(consoleUrl.hostname)) ctx.addIssue({ code: "custom", path: ["CONSOLE_APP_URL"], message: "Must be an https:// URL in production (session cookies are Secure)." });
      // Links one surface makes and the other checks can't fall back to a per-surface secret.
      if (!e.LINK_SIGNING_SECRET) ctx.addIssue({ code: "custom", path: ["LINK_SIGNING_SECRET"], message: "CarVolf-API needs LINK_SIGNING_SECRET (the same value as both web deployments)." });
    }
    if (e.DEV_SKIP_MFA === "true") {
      ctx.addIssue({ code: "custom", path: ["DEV_SKIP_MFA"], message: "Development only. Remove it from the production environment." });
    }
    if (e.DEV_LOGIN_AUTOFILL === "true") {
      ctx.addIssue({ code: "custom", path: ["DEV_LOGIN_AUTOFILL"], message: "Development only. Remove it from the production environment." });
    }
    if (e.SEED_DEMO_USERS === "true") {
      ctx.addIssue({ code: "custom", path: ["SEED_DEMO_USERS"], message: "Development only. Remove it from the production environment." });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Validates a set of variables; throws one readable error naming every bad variable. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) return parsed.data;
  const fields = z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>;
  const lines = Object.entries(fields).map(([k, v]) => `  ${k}: ${(v ?? []).join("; ")}`);
  // Names and rules only, never the values.
  throw new Error(`Invalid environment variables:\n${lines.join("\n")}`);
}

export const env: Env = lazyObject(() => parseEnv(process.env));

/** Whether /api/console/v1 (the CarVolf Console app's API) answers, and the console accepts bearer tokens. */
export function consoleApiEnabled(): boolean {
  return env.CONSOLE_API_ENABLED === "true";
}

/** Whether the console's customer directory is switched on (CONSOLE_DIRECTORY_ENABLED=true). Off by default everywhere. */
export function directoryEnabled(): boolean {
  return env.CONSOLE_DIRECTORY_ENABLED === "true";
}

/** Whether CarVolf-API serves its OpenAPI spec and Swagger UI: API_DOCS_ENABLED=true, or a development build. */
export function apiDocsEnabled(): boolean {
  return env.API_DOCS_ENABLED === "true" || process.env.NODE_ENV === "development";
}

/** Whether /api/v1 (the mobile app's API) answers at all. */
export function mobileApiEnabled(): boolean {
  return env.MOBILE_API_ENABLED === "true";
}

/** Key for links made in one app and checked in the other (see LINK_SIGNING_SECRET). */
/**
 * The auth base secret of the current request's surface: the console's on CarVolf-API for console
 * requests (CONSOLE_BETTER_AUTH_SECRET), otherwise BETTER_AUTH_SECRET, as before.
 */
export function surfaceAuthSecret(surface: Surface = currentSurface()): string {
  // Outside production a missing console secret falls back to the base one: authSecret() derives a
  // separate key per app from it anyway. Production refuses to start without it (envSchema).
  if (surface === "console" && env.APP_SURFACE === "api") return env.CONSOLE_BETTER_AUTH_SECRET ?? env.BETTER_AUTH_SECRET;
  return env.BETTER_AUTH_SECRET;
}

/**
 * The public origin people sign in on for the current request's surface: the console web app's on
 * CarVolf-API for console requests (CONSOLE_APP_URL), otherwise BETTER_AUTH_URL, as before.
 */
export function surfaceAuthUrl(surface: Surface = currentSurface()): string {
  if (surface === "console" && env.APP_SURFACE === "api") return env.CONSOLE_APP_URL ?? env.BETTER_AUTH_URL;
  return env.BETTER_AUTH_URL;
}

export function linkSigningSecret(): string {
  return env.LINK_SIGNING_SECRET ?? env.BETTER_AUTH_SECRET;
}

/** The garage app's public address: links for garages must open there, even when the console creates them. */
export function garageAppUrl(): string {
  return env.GARAGE_APP_URL ?? env.BETTER_AUTH_URL;
}

/** Whether garage backups can run: the encryption key is set. */
export function backupsEnabled(): boolean {
  return Boolean(env.BACKUP_ENCRYPTION_KEY);
}

/** Whether garages can connect Google Drive for backups: backups on and both OAuth values set. */
export function googleDriveEnabled(): boolean {
  return backupsEnabled() && Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
}

/**
 * The public origin people sign in on for this request's surface (surfaceAuthUrl). Browsers reach /api/* through the
 * web app's forwarding to the API app, so a URL meant for a browser (OAuth redirect URIs, redirects
 * back to a page) is built from this, never from the request's own host.
 */
export function appOrigin(): string {
  return new URL(surfaceAuthUrl()).origin;
}
