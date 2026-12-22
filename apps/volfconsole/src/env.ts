import { z } from "zod";
import { lazyObject } from "@/lib/lazy";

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
    /** Connections per server instance. Keep small on Vercel (each function instance has its own pool); Neon's pooler fans in. */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    BETTER_AUTH_SECRET: z.string().min(32, "Generate with: openssl rand -base64 32"),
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
    /**
     * Which app this deployment serves: garage, console, or all (local development and tests).
     * See src/lib/surface.ts. Production must choose garage or console.
     */
    APP_SURFACE: optional.pipe(z.enum(["garage", "console", "all"]).optional()),
    /**
     * The garage app's public address, for links the console creates for garages (owner invites,
     * vehicle QR, gate pass). Required on the console deployment; defaults to BETTER_AUTH_URL elsewhere.
     */
    GARAGE_APP_URL: optional.pipe(z.url().optional()),
    // Development helpers, read here only so production can refuse them.
    /**
     * Turns on bearer tokens for the CarVolf Console app's API (docs/architecture/console-mobile-api.md).
     * The API's routes are served by apps/garage on the console surface for now; off unless "true".
     */
    CONSOLE_API_ENABLED: optional.pipe(z.enum(["true", "false"], { message: 'Use "true" or "false".' }).optional()),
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
    if (e.APP_SURFACE !== "garage" && e.APP_SURFACE !== "console") {
      ctx.addIssue({ code: "custom", path: ["APP_SURFACE"], message: "Set garage (the garage app) or console (the CarVolf console) in production." });
    }
    if (e.APP_SURFACE === "console" && !e.GARAGE_APP_URL) {
      ctx.addIssue({ code: "custom", path: ["GARAGE_APP_URL"], message: "The console needs the garage app's address for garage links, e.g. https://garage.carvolf.com" });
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

/** Whether the console accepts bearer tokens (the CarVolf Console app's API). */
export function consoleApiEnabled(): boolean {
  return env.CONSOLE_API_ENABLED === "true";
}

/** The garage app's public address: links for garages must open there, even when the console creates them. */
export function garageAppUrl(): string {
  return env.GARAGE_APP_URL ?? env.BETTER_AUTH_URL;
}
