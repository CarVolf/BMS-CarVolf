import "server-only";
import { isIP } from "node:net";
import { headers } from "next/headers";
import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { rateLimit } from "@bms-carvolf/database/schema";
import { uuidv7 } from "@bms-carvolf/database/id";
import type { DbOrTx } from "./db/types";
import { log } from "./observability/logger";

/*
 * Fixed-window rate limiter for server actions, pages and route handlers, stored in the
 * `rate_limit` table that Better Auth also uses for its own endpoints.
 *
 * Rows written here have keys starting with "app:", so they never collide with Better Auth's
 * "<ip>|<path>" keys. For these rows `last_request` holds the END of the current window
 * (epoch ms), not the time of the last request: Better Auth prunes rows whose last_request is
 * older than its longest window, and storing the window end keeps a long window (15 minutes,
 * an hour) from being pruned while it is still running.
 *
 * One INSERT … ON CONFLICT DO UPDATE per check, so concurrent requests can't both pass on a
 * stale read. Blocked attempts still count but never extend the window.
 */

export type LimitRule = { max: number; windowSec: number };
export type LimitResult = { allowed: true; remaining: number } | { allowed: false; retryAfter: number };

export async function limit(key: string, rule: LimitRule, conn: DbOrTx = db): Promise<LimitResult> {
  const now = Date.now();
  const end = now + rule.windowSec * 1000;
  const fullKey = key.startsWith("app:") ? key : `app:${key}`;
  try {
    const [row] = await conn
      .insert(rateLimit)
      .values({ id: uuidv7(), key: fullKey, count: 1, lastRequest: end })
      .onConflictDoUpdate({
        target: rateLimit.key,
        set: {
          count: sql`case when ${rateLimit.lastRequest} <= ${now} then 1 else ${rateLimit.count} + 1 end`,
          lastRequest: sql`case when ${rateLimit.lastRequest} <= ${now} then ${end} else ${rateLimit.lastRequest} end`,
        },
      })
      .returning({ count: rateLimit.count, windowEnd: rateLimit.lastRequest });
    if (row!.count <= rule.max) return { allowed: true, remaining: rule.max - row!.count };
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((Number(row!.windowEnd) - now) / 1000)) };
  } catch (err) {
    // Fail open: the limiter is a brake, not the lock. Every caller still runs its own
    // authorisation, and the action itself needs the same database.
    log.warn("rate_limit.unavailable", { key: fullKey.split(":").slice(0, 2).join(":"), error: err instanceof Error ? err.message : String(err) });
    return { allowed: true, remaining: 0 };
  }
}

/** Checks several limits; the first one that refuses wins. Every limit is counted. */
export async function limitAll(checks: { key: string; rule: LimitRule }[], conn: DbOrTx = db): Promise<LimitResult> {
  let refused: LimitResult | null = null;
  let remaining = Infinity;
  for (const c of checks) {
    const r = await limit(c.key, c.rule, conn);
    if (!r.allowed) refused = refused && !refused.allowed && refused.retryAfter >= r.retryAfter ? refused : r;
    else remaining = Math.min(remaining, r.remaining);
  }
  return refused ?? { allowed: true, remaining: Number.isFinite(remaining) ? remaining : 0 };
}

/* ---------- client IP ---------- */

/**
 * Headers that carry the client IP, in order. Only headers the platform overwrites are safe:
 * on Vercel `x-real-ip` / `x-forwarded-for` are set by the edge network. Elsewhere set
 * TRUSTED_IP_HEADERS to the header your proxy sets (e.g. "cf-connecting-ip").
 * Better Auth uses the same list (advanced.ipAddress.ipAddressHeaders).
 */
export function ipAddressHeaders(source: Record<string, string | undefined> = process.env): string[] {
  const configured = source.TRUSTED_IP_HEADERS?.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (configured?.length) return configured;
  return source.VERCEL ? ["x-real-ip", "x-forwarded-for"] : ["x-forwarded-for"];
}

/**
 * The client IP from trusted headers, or null. A header holding a chain ("a, b") is skipped,
 * as Better Auth does without trustedProxies: the leftmost entry is client-controlled.
 * Development and test fall back to 127.0.0.1.
 */
export function clientIpFrom(h: Pick<Headers, "get">, names = ipAddressHeaders(), nodeEnv = process.env.NODE_ENV): string | null {
  for (const name of names) {
    const value = h.get(name)?.trim();
    if (!value || value.includes(",")) continue;
    const ip = value.startsWith("::ffff:") && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
    if (isIP(ip)) return ip.toLowerCase();
  }
  return nodeEnv === "production" ? null : "127.0.0.1";
}

let warnedNoIp = false;

/** Per-IP limit for the current request. Without a trusted IP the check is skipped (and logged once). */
export async function limitByIp(name: string, rule: LimitRule): Promise<LimitResult> {
  // Request-time only (Cache Components): never part of a prerender.
  await connection();
  const ip = clientIpFrom(await headers());
  if (!ip) {
    if (!warnedNoIp) log.warn("rate_limit.no_client_ip", { name, hint: "Set TRUSTED_IP_HEADERS to the header your proxy sets." });
    warnedNoIp = true;
    return { allowed: true, remaining: rule.max };
  }
  return limit(`app:${name}:ip:${ip}`, rule);
}

export function limitByUser(name: string, userId: string, rule: LimitRule): Promise<LimitResult> {
  return limit(`app:${name}:user:${userId}`, rule);
}

/* ---------- responses ---------- */

/** "Too many attempts. Try again in 3 minutes." */
export function tooManyMessage(retryAfter: number, what = "attempts"): string {
  const minutes = Math.ceil(retryAfter / 60);
  const wait = retryAfter < 60 ? `${retryAfter} second${retryAfter === 1 ? "" : "s"}` : `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `Too many ${what}. Try again in ${wait}.`;
}

/** 429 for route handlers, with Retry-After. */
export function tooManyResponse(r: Extract<LimitResult, { allowed: false }>, what?: string): Response {
  return new Response(tooManyMessage(r.retryAfter, what), {
    status: 429,
    headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(r.retryAfter), "cache-control": "no-store" },
  });
}

/** What a refused auth path was counting, for the message: "Too many sign-in attempts. …". */
function authLimitSubject(path: string): string {
  if (path.endsWith("/sign-in/email")) return "sign-in attempts";
  if (path.includes("/two-factor/verify-")) return "code attempts";
  return "requests";
}

/**
 * Better Auth's own per-IP limiter (rateLimit in src/server/auth/auth.ts) answers 429 with "Too many
 * requests. Please try again later." and the wait in a non-standard X-Retry-After header. This turns
 * that into the app's wording with the wait in it, and a standard Retry-After, so the sign-in form,
 * the mobile apps and anything else can tell the person how long to wait. Other responses, and 429s
 * the auth hooks raised with their own message, pass through unchanged.
 */
export async function explainAuthRateLimit(request: Request, response: Response): Promise<Response> {
  const header = response.status === 429 ? response.headers.get("x-retry-after") : null;
  const wait = header ? Number(header) : NaN;
  if (!Number.isFinite(wait)) return response;
  const retryAfter = Math.max(1, Math.ceil(wait));
  const message = tooManyMessage(retryAfter, authLimitSubject(new URL(request.url).pathname));
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  headers.set("retry-after", String(retryAfter));
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify({ code: "RATE_LIMITED", message }), { status: 429, statusText: "Too Many Requests", headers });
}

/** Shared rules, so call sites stay consistent. */
export const RATE_LIMITS = {
  /** Public set-password form. */
  setPasswordIp: { max: 10, windowSec: 15 * 60 },
  setPasswordUid: { max: 5, windowSec: 15 * 60 },
  /** Forgot Password: requests per IP, and per typed address (an inbox can't be flooded with links). */
  passwordResetIp: { max: 5, windowSec: 15 * 60 },
  passwordResetEmail: { max: 3, windowSec: 60 * 60 },
  /** Public rating page: submissions per IP, and wrong-mobile attempts per rating link. */
  ratingIp: { max: 20, windowSec: 15 * 60 },
  ratingToken: { max: 5, windowSec: 15 * 60 },
  /** Completed Jobs → Email: rating emails per visit, so a double click can't spam the customer. */
  ratingEmail: { max: 3, windowSec: 60 * 60 },
  /** Public vehicle history page behind the windscreen QR. */
  publicVehicleIp: { max: 60, windowSec: 60 },
  /** Payments to CarVolf: new service-history payments per IP; reference numbers sent, per IP and per payment link. */
  paymentCreateIp: { max: 10, windowSec: 15 * 60 },
  paymentReferenceIp: { max: 20, windowSec: 15 * 60 },
  paymentReferenceToken: { max: 10, windowSec: 15 * 60 },
  /** Gate OTP, on top of the 5-wrong-attempts lock per pass. */
  gateVerifyUser: { max: 30, windowSec: 10 * 60 },
  gateVerifyPass: { max: 10, windowSec: 10 * 60 },
  /** CSV exports. */
  exportUser: { max: 20, windowSec: 10 * 60 },
  /** Issuing set-password links and temporary passwords (staff, console admins, garage owners). */
  inviteUser: { max: 20, windowSec: 60 * 60 },
  /** Replacing a temporary password: wrong guesses at the current one are capped. */
  changePasswordUser: { max: 5, windowSec: 15 * 60 },
  /** Sign-in attempts per account, on top of Better Auth's per-IP limit: stops guessing one password from many addresses. */
  signInAccount: { max: 10, windowSec: 15 * 60 },
  /**
   * Two-step sign-in codes per IP (Better Auth's customRules on the verify paths), on top of the
   * per-account lock after 5 wrong codes. Matches consoleMfaIp on the console app's API.
   */
  signInCodeIp: { max: 10, windowSec: 10 * 60 },
  /** Self check-in/out: a wrong garage QR code can't be guessed at. */
  attendanceSelfUser: { max: 10, windowSec: 10 * 60 },
  /** Notification bell polling; generous. */
  notificationsUser: { max: 120, windowSec: 60 },
  /** Mobile app sign-in per IP (POST /api/v1/auth/sign-in); matches Better Auth's limit on the web form. */
  mobileSignInIp: { max: 5, windowSec: 60 },
  /** Every other mobile API request, per person. */
  mobileApiUser: { max: 300, windowSec: 60 },
  /** CarVolf Console app (/api/console/v1): password step per IP, code step per IP, every other request per person. */
  consoleSignInIp: { max: 5, windowSec: 60 },
  consoleMfaIp: { max: 10, windowSec: 10 * 60 },
  consoleApiUser: { max: 120, windowSec: 60 },
  /** Settings → Backups: Back Up Now per garage, and password attempts before a restore per person. */
  backupNowGarage: { max: 3, windowSec: 10 * 60 },
  restoreUser: { max: 5, windowSec: 15 * 60 },
  /** Settings → Support Access: support codes issued per garage. */
  supportCodeGarage: { max: 10, windowSec: 60 * 60 },
  /** Open Garage: support code tries per Super Admin, on top of the per-code lock. */
  supportCodeAdmin: { max: 20, windowSec: 15 * 60 },
} satisfies Record<string, LimitRule>;
