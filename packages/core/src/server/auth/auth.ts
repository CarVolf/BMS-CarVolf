import "server-only";
import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { deleteSessionCookie } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";
import { bearer, twoFactor } from "better-auth/plugins";
import { and, eq, isNull } from "drizzle-orm";
import { consoleApiEnabled, env, surfaceAuthSecret, surfaceAuthUrl } from "../../env";
import { perCallObject } from "../../lib/lazy";
import { signInRefusal, type Surface } from "@bms-carvolf/authorization/surface";
import { sessionPolicy } from "@bms-carvolf/authorization/session-policy";
import { authSecret } from "@bms-carvolf/authorization/auth-secret";
import { db } from "../db";
import * as schema from "@bms-carvolf/database/schema";
import { ipAddressHeaders, limit, RATE_LIMITS, tooManyMessage } from "../rate-limit";
import { recordSecurityEventSafely } from "./security-events";
import { currentSurface } from "../surface";

/** The request headers inside a Better Auth hook (for the audit trail's IP network and browser). */
const hookHeaders = (ctx: { headers?: HeadersInit; request?: Request }) => new Headers(ctx.headers ?? ctx.request?.headers);

/**
 * Identity only: users, sessions, passwords. Authorisation (garage roles, platform
 * areas, plan gating) lives in src/server/auth/session.ts.
 */
/** How long "Trust this device" skips the code on one browser. */
export const TRUSTED_DEVICE_DAYS = 30;

function createAuth(surface: Surface) {
  const production = env.NODE_ENV === "production";
  // This app's own cookie name, signing key and session lifetime (G1, docs/security/rbac-permission-matrix.md).
  const policy = sessionPolicy(surface);
  // The surface's own public origin and base secret (CarVolf-API holds both surfaces' values).
  const authUrl = surfaceAuthUrl(surface);
  return betterAuth({
    baseURL: authUrl,
    secret: authSecret(surfaceAuthSecret(surface), policy.app),
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      // Self sign-up is off: staff join by invite, garages are created by CarVolf.
      // Outside production the sign-up endpoint stays open for local tooling only; no page links to it.
      disableSignUp: production,
      // Turn on once an email provider is wired up (plan phase 1 follow-up / R2).
      requireEmailVerification: false,
    },
    session: {
      expiresIn: policy.expiresIn,
      updateAge: policy.updateAge,
      cookieCache: policy.cookieCacheMaxAge ? { enabled: true, maxAge: policy.cookieCacheMaxAge } : { enabled: false },
      // Which app made the session; session.ts accepts only this app's (packages/authorization/src/session-policy.ts).
      additionalFields: {
        app: { type: "string", required: false, input: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => ({ data: { ...session, app: policy.app } }),
        },
      },
    },
    user: {
      additionalFields: {
        phone: { type: "string", required: false },
      },
    },
    /*
     * Stored in the rate_limit table so limits hold across serverless instances and restarts.
     * Keys are "<client ip>|<path>". Paths not listed get 100 requests a minute per IP. A refusal
     * reaches the browser through explainAuthRateLimit (src/server/rate-limit.ts), which puts the
     * wait in the message. Per-account limits are in the before hook below.
     */
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimit",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        // The code step of two-step sign-in. Replaces the plugin's own 3 per 10 seconds, which allows
        // over 1,000 guesses an hour from one address; enrolment and the other /two-factor/ paths keep it.
        "/two-factor/verify-totp": { window: RATE_LIMITS.signInCodeIp.windowSec, max: RATE_LIMITS.signInCodeIp.max },
        "/two-factor/verify-backup-code": { window: RATE_LIMITS.signInCodeIp.windowSec, max: RATE_LIMITS.signInCodeIp.max },
        "/sign-up/email": { window: 60, max: 3 },
        "/change-password": { window: 60, max: 5 },
        "/change-email": { window: 60, max: 3 },
        "/request-password-reset": { window: 15 * 60, max: 3 },
        "/forget-password": { window: 15 * 60, max: 3 },
        "/reset-password": { window: 15 * 60, max: 5 },
        "/send-verification-email": { window: 15 * 60, max: 3 },
        // Called by the client SDK (useSession); keep it generous.
        "/get-session": { window: 60, max: 300 },
      },
    },
    advanced: {
      // Separate from the other app's cookie even on one host (local development).
      cookiePrefix: policy.cookiePrefix,
      // Client IP for rate limits: only headers the platform overwrites (see src/server/rate-limit.ts).
      ipAddress: { ipAddressHeaders: ipAddressHeaders() },
      // Session cookies are HttpOnly and SameSite=Lax (Better Auth defaults), and Secure with the
      // __Secure- prefix whenever the surface's auth URL is https, which src/env.ts requires in production.
    },
    // The surface's own web origin (baseURL) is trusted automatically; nothing else is.
    trustedOrigins: [authUrl],
    /*
     * Public routes the app never calls. Profile, password and account changes go through the
     * app's own server actions (validated, rate-limited and audited); leaving these open would let
     * a signed-in user bypass that, e.g. set an unvalidated phone, change a password without the
     * activity log, or start a reset flow that has no email to deliver it. Server-side auth.api
     * calls are unaffected (disabledPaths applies to HTTP requests only).
     */
    disabledPaths: [
      "/update-user",
      "/change-email",
      "/change-password",
      "/delete-user",
      "/request-password-reset",
      "/forget-password",
      "/reset-password",
      "/send-verification-email",
      "/verify-email",
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Sign-out is audited here, while the session still exists to say whose it was (G6).
        if (ctx.path === "/sign-out") {
          const current = await getSessionFromCtx(ctx).catch(() => null);
          if (current) await recordSecurityEventSafely({ event: "sign_out", userId: current.user.id, headers: hookHeaders(ctx) });
          return;
        }
        if (policy.mfa === "required") {
          // Two-step sign-in is compulsory here (G11): it can't be switched off. A device the person
          // chose to trust skips the code for TRUSTED_DEVICE_DAYS (see the sign-in hook below).
          if (ctx.path === "/two-factor/disable") throw new APIError("FORBIDDEN", { message: MFA_CANT_DISABLE });
        }
        if (policy.app === "garage" && ctx.path?.startsWith("/two-factor/")) {
          // A CarVolf console admin's two-step sign-in belongs to the console (see consoleOwnsMfa).
          const current = await getSessionFromCtx(ctx).catch(() => null);
          if (current && (await consoleOwnsMfa(current.user.id))) throw new APIError("FORBIDDEN", { message: MFA_IN_CONSOLE });
        }
        if (MFA_VERIFY_PATHS.has(ctx.path ?? "")) {
          await refuseWhileCodeLocked(ctx);
          return;
        }
        if (ctx.path !== "/sign-in/email") return;
        /*
         * Per-account sign-in limit (the rate limits above are per IP). The key is a hash of the
         * email, so the rate_limit table never holds addresses. Counts every attempt, so a person
         * who mistypes ten times in 15 minutes waits too; the message says how long.
         */
        const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
        if (!email) return;
        const key = createHash("sha256").update(email, "utf8").digest("hex").slice(0, 40);
        const result = await limit(`sign-in:account:${key}`, RATE_LIMITS.signInAccount);
        if (!result.allowed) {
          await recordSecurityEventSafely({ event: "sign_in_throttled", ...(await accountFor(email)), headers: hookHeaders(ctx) });
          throw new APIError("TOO_MANY_REQUESTS", { code: "RATE_LIMITED", message: tooManyMessage(result.retryAfter, "sign-in attempts for this account") }, { "retry-after": String(result.retryAfter) });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const path = ctx.path ?? "";
        const returned = ctx.context.returned;
        const failed = returned instanceof APIError;

        if (path === "/two-factor/disable" && !failed) {
          // Only reachable where two-step sign-in is optional (the before hook refuses it otherwise).
          const current = ctx.context.session;
          if (current) await recordSecurityEventSafely({ event: "mfa_disabled", userId: current.user.id, headers: hookHeaders(ctx) });
          return;
        }

        if (path === "/two-factor/generate-backup-codes" && !failed) {
          const current = ctx.context.session;
          if (current) await recordSecurityEventSafely({ event: "mfa_backup_codes_regenerated", userId: current.user.id, headers: hookHeaders(ctx) });
          return;
        }

        if (MFA_VERIFY_PATHS.has(path)) {
          // Enrolment confirms a code while already signed in; sign-in confirms one without a session.
          const enrolling = Boolean(ctx.context.session);
          const created = ctx.context.newSession;
          if (failed || !created) {
            const userId = ctx.context.session?.user.id ?? (await pendingMfaUser(ctx));
            await recordSecurityEventSafely({ event: "mfa_failed", userId, headers: hookHeaders(ctx), detail: { stage: enrolling ? "enrolment" : "sign_in" } });
            return;
          }
          if (enrolling) {
            await recordSecurityEventSafely({ event: "mfa_enrolled", userId: created.user.id, headers: hookHeaders(ctx) });
            return;
          }
          // The code completes a sign-in: the app's access rule applies now, as after a password.
          if (path === "/two-factor/verify-backup-code") await recordSecurityEventSafely({ event: "mfa_backup_code_used", userId: created.user.id, headers: hookHeaders(ctx) });
          await admitOrRefuse(surface, ctx, created, { mfa: path === "/two-factor/verify-backup-code" ? "backup_code" : "totp" });
          if (ctx.body?.trustDevice === true) await recordSecurityEventSafely({ event: "mfa_device_trusted", userId: created.user.id, headers: hookHeaders(ctx), detail: { days: TRUSTED_DEVICE_DAYS } });
          return;
        }

        if (path !== "/sign-in/email") return;
        const created = ctx.context.newSession;
        if (created && policy.app === "garage" && (created.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled && (await consoleOwnsMfa(created.user.id))) {
          // The console's code can't be checked here (see consoleOwnsMfa): this sign-in stays
          // password-only, as before two-step sign-in came to the garage app. This hook runs before
          // the two-factor plugin's, which reads this flag to decide whether to ask for a code.
          (created.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled = false;
        }
        if (created && policy.mfa !== "off" && (created.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled) {
          if (await codeRequired(ctx)) {
            // Password right, and this account signs in with a code too. This hook runs before the
            // two-factor plugin's, which deletes this session and asks for the code; access is
            // checked, and the sign-in recorded, once the code is accepted.
            await recordSecurityEventSafely({ event: "mfa_challenge", userId: created.user.id, headers: hookHeaders(ctx) });
            return;
          }
          // A device this person trusted with a code: the plugin keeps the session (and renews the
          // trust), so the access rule applies here, exactly as after a code.
          await admitOrRefuse(surface, ctx, created, { mfa: "trusted_device" });
          return;
        }
        if (created) {
          await admitOrRefuse(surface, ctx, created, {});
          return;
        }
        if (failed) {
          // Wrong password or unknown address: Better Auth answers the same way to both, and so does the trail.
          const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
          await recordSecurityEventSafely({ event: "sign_in_failed", ...(await accountFor(email)), headers: hookHeaders(ctx), detail: { status: returned.status } });
        }
      }),
    },
    plugins: [
      ...(policy.mfa !== "off"
        ? [
            twoFactor({
              // The name the authenticator app shows next to the code.
              issuer: policy.app === "console" ? "CarVolf Console" : "CarVolf Garage",
              // The first code confirms the authenticator before two-step sign-in turns on.
              skipVerificationOnEnable: false,
              backupCodeOptions: { amount: 10, length: 10 },
              // Five wrong codes lock the account's code check for 15 minutes.
              accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
              // "Trust this device": no code on this browser for 30 days, renewed at each sign-in.
              // Disabling the admin, resetting their two-step sign-in or changing their password ends it.
              trustDeviceMaxAge: TRUSTED_DEVICE_DAYS * 24 * 60 * 60,
            }),
          ]
        : []),
      /*
       * The mobile apps' sign-in (docs/architecture/mobile-api-v1.md, console-mobile-api.md): a
       * request with "Authorization: Bearer <token>" is read as that session. Only signed tokens are
       * accepted. The console takes them only while CONSOLE_API_ENABLED is on; otherwise it stays
       * cookie-only. Tokens are handed out by the API's sign-in routes alone; the browser's auth
       * route strips the plugin's set-auth-token header, so page scripts never see a session token.
       */
      ...(surface === "console" && !consoleApiEnabled() ? [] : [bearer({ requireSignature: true })]),
      nextCookies(), // must stay last
    ],
  });
}

/**
 * Whether this password sign-in still needs a code, as the two-factor plugin decides it (false when
 * the browser carries a valid trusted-device cookie for this account). Unknown means a code.
 */
async function codeRequired(ctx: HookCtx): Promise<boolean> {
  const plugin = ctx.context.getPlugin?.("two-factor") as { shouldRequireTwoFactor?: (c: HookCtx) => Promise<boolean> } | null | undefined;
  if (typeof plugin?.shouldRequireTwoFactor !== "function") return true;
  return plugin.shouldRequireTwoFactor(ctx).catch(() => true);
}

/**
 * The two-factor plugin locks an account's code check for 15 minutes after 5 wrong codes in a row
 * (accountLockout below), but says only "try again later". While that lock holds, refuse here with
 * the time left. Mid sign-in the account is the pending challenge's; while enrolling, the session's.
 */
async function refuseWhileCodeLocked(ctx: HookCtx): Promise<void> {
  const current = await getSessionFromCtx(ctx).catch(() => null);
  const userId = current?.user.id ?? (await pendingMfaUser(ctx));
  if (!userId) return;
  const [row] = await db.select({ lockedUntil: schema.twoFactor.lockedUntil }).from(schema.twoFactor).where(eq(schema.twoFactor.userId, userId)).limit(1);
  const left = row?.lockedUntil ? Math.ceil((row.lockedUntil.getTime() - Date.now()) / 1000) : 0;
  if (left <= 0) return;
  throw new APIError("TOO_MANY_REQUESTS", { code: "MFA_LOCKED", message: tooManyMessage(left, "wrong codes") }, { "retry-after": String(left) });
}

/** Endpoints that complete two-step sign-in with a code. */
const MFA_VERIFY_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
const MFA_CANT_DISABLE = "Two-step sign-in can't be turned off for CarVolf Console accounts.";
const MFA_IN_CONSOLE = "Your two-step sign-in is managed in the CarVolf Console.";

/**
 * Whether this account is a CarVolf console admin (any status), whose two-step sign-in is the
 * console's. Each app encrypts authenticator secrets with its own derived key (auth-secret.ts), so
 * the garage app can't check a code the console set up, and setting one up here would overwrite
 * the console's. The garage app therefore never asks such an account for a code, nor lets it change
 * two-step sign-in; inviteAdmin clears any garage-made set-up when someone becomes a console admin.
 */
async function consoleOwnsMfa(userId: string): Promise<boolean> {
  const [row] = await db.select({ id: schema.platformAdmin.id }).from(schema.platformAdmin).where(eq(schema.platformAdmin.userId, userId)).limit(1);
  return Boolean(row);
}

type NewSession = { user: { id: string }; session: { token: string } };
type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Each app signs in only the people provisioned for it (signInRefusal, G3): active garage staff on
 * the garage app, active console admins on the console. Access to one never implies the other.
 * Runs once the person is fully signed in (after the password, or after the code where two-step
 * sign-in applies), so a refusal never tells a stranger which emails have accounts. A refused
 * session is deleted and its cookies cleared; the guards in session.ts apply the same rule on every
 * request.
 */
async function admitOrRefuse(surface: Surface, ctx: HookCtx, created: NewSession, detail: Record<string, unknown>): Promise<void> {
  const userId = created.user.id;
  if (surface === "all") {
    await recordSecurityEventSafely({ event: "sign_in", userId, headers: hookHeaders(ctx), detail });
    return;
  }
  const [[admin], [member]] = await Promise.all([
    db.select({ status: schema.platformAdmin.status }).from(schema.platformAdmin).where(eq(schema.platformAdmin.userId, userId)),
    db
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .innerJoin(schema.garage, eq(schema.staff.garageId, schema.garage.id))
      .where(and(eq(schema.staff.userId, userId), eq(schema.staff.status, "active"), isNull(schema.staff.deletedAt), isNull(schema.garage.deletedAt)))
      .limit(1),
  ]);
  const refusal = signInRefusal(surface, { consoleAdmin: admin?.status ?? null, garageStaff: Boolean(member) });
  if (!refusal) {
    await recordSecurityEventSafely({ event: "sign_in", userId, headers: hookHeaders(ctx), detail });
    return;
  }
  await recordSecurityEventSafely({ event: "sign_in_refused", userId, headers: hookHeaders(ctx), detail: { ...detail, app: surface } });
  await ctx.context.internalAdapter.deleteSession(created.session.token);
  deleteSessionCookie(ctx);
  throw new APIError("FORBIDDEN", { message: refusal });
}

/**
 * Whose code this is, mid sign-in: the two-factor plugin's signed challenge cookie names a
 * verification row holding the user id (the same lookup the plugin makes). Null when there is no
 * pending challenge or it has expired.
 */
async function pendingMfaUser(ctx: HookCtx): Promise<string | null> {
  try {
    const cookie = ctx.context.createAuthCookie("two_factor");
    const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (!identifier) return null;
    const pending = await ctx.context.internalAdapter.findVerificationValue(identifier);
    return pending?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * The account an email belongs to, for the audit trail: its user id when there is one, otherwise the
 * typed address (stored only as a keyed hash). Never returned to the person signing in.
 */
async function accountFor(email: string): Promise<{ userId: string | null; email: string }> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return { userId: null, email: "" };
  const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, normalized)).limit(1);
  return { userId: u?.id ?? null, email: normalized };
}

/** Created on first use, not at import, so `next build` needs no auth secret (see src/lib/lazy.ts). */
type Auth = ReturnType<typeof createAuth>;
const instances = new Map<Surface, Auth>();

/** The auth instance of one surface: its own cookie names, derived secret, session rules and origin. Created on first use. */
export function authFor(surface: Surface): Auth {
  let instance = instances.get(surface);
  if (!instance) {
    instance = createAuth(surface);
    instances.set(surface, instance);
  }
  return instance;
}

/**
 * The current request's auth instance (currentSurface()). A web deployment only ever has its own;
 * CarVolf-API picks per request. Resolved on every use, never at import, so `next build` needs no
 * auth secret (see src/lib/lazy.ts).
 */
export const auth: Auth = perCallObject(() => authFor(currentSurface()));

export type Session = typeof auth.$Infer.Session;
