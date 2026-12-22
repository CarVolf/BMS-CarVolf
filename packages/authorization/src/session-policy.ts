import type { Surface } from "./surface";

/**
 * Session rules per app. Garage and VolfConsole are separate security domains: each has its own
 * cookie name, signing key (see auth-secret.ts) and lifetime, and every session row records which
 * app created it, so a session from one app is never accepted by the other, even though both
 * share one database. See docs/security/rbac-permission-matrix.md (G1).
 *
 * Pure: imported by the proxy (no Node APIs there) as well as by the server.
 */

/** Which app a session belongs to. "local" is development and tests (APP_SURFACE=all), never production. */
export type SessionApp = "garage" | "console" | "local";

export type SessionPolicy = {
  app: SessionApp;
  /** Better Auth cookie prefix: `<prefix>.session_token` (with `__Secure-` in front on https). */
  cookiePrefix: string;
  /** Seconds a session lives without use. Sliding: each refresh pushes it out again. */
  expiresIn: number;
  /** Seconds between refreshes of the expiry. */
  updateAge: number;
  /** Seconds after sign-in when the session ends however active it is; null for no limit. */
  absoluteMaxAge: number | null;
  /**
   * Seconds Better Auth may trust its signed session cookie without reading the session row.
   * Null turns the cache off. The app's own guard (session.ts) reads the row on every request
   * either way, so a revoked session stops working at once.
   */
  cookieCacheMaxAge: number | null;
  /**
   * "required": every account signs in with a one-time code after the password, and an account
   * without one set up can open nothing but the set-up page (G11). "optional": each person may turn
   * it on (and off again, with their password) in My Profile; accounts that have it on are asked
   * for a code (finding F-21). "off": password only.
   */
  mfa: "required" | "optional" | "off";
};

/** Where a console account without two-step sign-in set up is sent until it is. */
export const MFA_SETUP_PATH = "/two-factor";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const GARAGE: SessionPolicy = {
  app: "garage",
  cookiePrefix: "cvbms-garage",
  expiresIn: 7 * DAY,
  updateAge: DAY,
  absoluteMaxAge: null,
  cookieCacheMaxAge: 5 * MINUTE,
  // Optional for now (owner decision, 3 Dec 2026): Garage Admins are encouraged, nobody is forced.
  mfa: "optional",
};

/** Privileged staff: signed out after 30 minutes idle and after 12 hours in any case. */
const CONSOLE: SessionPolicy = {
  app: "console",
  cookiePrefix: "cvbms-console",
  expiresIn: 30 * MINUTE,
  updateAge: 5 * MINUTE,
  absoluteMaxAge: 12 * HOUR,
  cookieCacheMaxAge: null,
  mfa: "required",
};

/** The console on a developer's machine with DEV_SKIP_MFA=true: password only. */
const CONSOLE_WITHOUT_MFA: SessionPolicy = { ...CONSOLE, mfa: "off" };

/**
 * Local testing only: DEV_SKIP_MFA=true signs in to the console without the one-time code. Works
 * only under `next dev`; a build ignores it, and both apps' env.ts refuse it in production.
 */
function devSkipsMfa(): boolean {
  return process.env.NODE_ENV === "development" && process.env.DEV_SKIP_MFA === "true";
}

const LOCAL: SessionPolicy = { ...GARAGE, app: "local", cookiePrefix: "cvbms-local" };

export function sessionPolicy(surface: Surface): SessionPolicy {
  if (surface === "garage") return GARAGE;
  if (surface === "console") return devSkipsMfa() ? CONSOLE_WITHOUT_MFA : CONSOLE;
  return LOCAL;
}

export type SessionRow = { app: string | null; createdAt: Date; expiresAt: Date };

/**
 * Whether a session row may be used by this app right now. Deny by default: a row with no app
 * (created before sessions were tagged) or another app's tag is refused, except in local
 * development, where one server plays both apps.
 */
export function sessionUsable(policy: SessionPolicy, row: SessionRow | null | undefined, now: Date = new Date()): boolean {
  if (!row) return false;
  if (row.expiresAt.getTime() <= now.getTime()) return false;
  if (policy.app !== "local" && row.app !== policy.app) return false;
  if (policy.absoluteMaxAge !== null && now.getTime() - row.createdAt.getTime() >= policy.absoluteMaxAge * 1000) return false;
  return true;
}
