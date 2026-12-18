import "server-only";
import { cookies, headers } from "next/headers";
import { eq } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { session as sessionTable } from "@bms-carvolf/database/schema";
import { sessionPolicy } from "@bms-carvolf/authorization/session-policy";
import { auth } from "../auth/auth";
import { SESSION_TOKEN_HEADER, withoutCookies } from "../auth/bearer";
import { recordSecurityEventSafely } from "../auth/security-events";
import { db } from "../db";
import { ApiError } from "./handler";

/*
 * Two-step sign-in for the CarVolf Console app (docs/architecture/console-mobile-api.md, section 3).
 *
 * On the web, a right password answers with a signed `two_factor` cookie naming the pending sign-in.
 * The phone has no cookie jar, so the API hands that signed value to the app as an opaque `challenge`
 * and turns it back into the cookie on the code step. Everything Better Auth's two-factor plugin and
 * the hooks in auth.ts do still applies: the 10-minute expiry, single use, five tries per challenge,
 * the account lockout, the mfa_* audit and the console-admin check (admitOrRefuse). No second TOTP
 * implementation exists.
 *
 * "Trust this device" works the same way: the plugin's signed `trust_device` cookie (a verification
 * row trust-device-…, 30 days) is handed to the app as an opaque `deviceToken`, and the password step
 * turns it back into that cookie. Only the body field can: the request's own cookies are always
 * removed. The plugin checks it, renews it at each trusted sign-in (the old one stops working, so the
 * answer always carries the new one) and forgetTrustedDevices (revoke.ts) ends it. Only an
 * authenticator code can create one; a backup code never does.
 */

/** Challenges are signed cookie values: short, but never trust the length a caller sends. */
export const CHALLENGE_MAX = 512;

/** Device tokens are signed cookie values too ("<hmac>!trust-device-<id>.<signature>"). */
export const DEVICE_TOKEN_MAX = 512;
export const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9%._~!-]+$/;

const SETUP_ON_WEB = "Set up two-step sign-in in the CarVolf Console on the web, then sign in here.";
const WRONG_CODE = "That code didn't work. Check the time on your phone and try again.";
const START_AGAIN = "That sign-in has expired. Enter your email and password again.";
/** The plugin's lockout (accountLockout in auth.ts); an upper bound, since the lock may have started earlier. */
const LOCKED_RETRY_AFTER_SECONDS = 15 * 60;
const LOCKED = "Too many wrong codes. Two-step sign-in is locked for this account for 15 minutes.";

export type SignedIn = {
  token: string;
  expiresAt: string;
  absoluteExpiresAt: string | null;
  user: { id: string; name: string; email: string };
  /** Present only when this phone is trusted: send it with the next password instead of a code. */
  deviceToken?: string;
  deviceTrustedUntil?: string;
};

/** The password step's answer: a challenge for the code, or (on a trusted phone) the session itself. */
export type PasswordStepResult =
  | { twoFactorRequired: true; challenge: string; challengeExpiresAt: string }
  | ({ twoFactorRequired: false } & SignedIn);

/** The two_factor cookie's name as the plugin sets it (with the __Secure- prefix on https). */
async function challengeCookieName(): Promise<string> {
  return (await auth.$context).createAuthCookie("two_factor").name;
}

/** The trust_device cookie's name as the plugin sets it. */
async function trustCookieName(): Promise<string> {
  return (await auth.$context).createAuthCookie("trust_device").name;
}

/** The plugin's trusted-device lifetime (trustDeviceMaxAge in auth.ts), for the app to show. */
async function trustedUntil(): Promise<string> {
  const plugin = (await auth.$context).getPlugin?.("two-factor") as { options?: { trustDeviceMaxAge?: number } } | null | undefined;
  const seconds = plugin?.options?.trustDeviceMaxAge ?? 30 * 24 * 60 * 60;
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/** Removes every auth cookie nextCookies() put on this response: the app uses the token and challenge only. */
async function dropAuthCookies(): Promise<void> {
  const context = await auth.$context;
  const jar = await cookies();
  const names = context.authCookies;
  for (const name of [names.sessionToken.name, names.sessionData.name, names.dontRememberToken.name, await challengeCookieName(), await trustCookieName()]) jar.delete(name);
}

/** The request's headers without cookies, so a browser's trusted-device or session cookie can never stand in for the code. */
async function bareHeaders(): Promise<Headers> {
  return withoutCookies(await headers());
}

/** A cookie's raw value from Set-Cookie headers, as the browser would send it back. */
export function setCookieValue(setCookies: string[], name: string): string | null {
  for (const line of setCookies) {
    const [pair] = line.split(";");
    const at = pair!.indexOf("=");
    if (at < 0 || pair!.slice(0, at).trim() !== name) continue;
    const value = pair!.slice(at + 1).trim();
    if (!value || /max-age=0(?!\d)/i.test(line)) return null;
    return value;
  }
  return null;
}

/**
 * Password step. Returns the challenge for the code step, or, when [deviceToken] is a trusted device
 * of this account that the plugin accepts, the session with the renewed token. A refused device token
 * just means a code, as on the web. An account that hasn't set up two-step sign-in gets no session at
 * all: setting it up needs a QR code and shows backup codes once, which stays on the web.
 */
export async function passwordStep(email: string, password: string, deviceToken?: string): Promise<PasswordStepResult> {
  const h = await bareHeaders();
  if (deviceToken) h.set("cookie", `${await trustCookieName()}=${deviceToken}`);
  let result;
  try {
    result = await auth.api.signInEmail({ body: { email, password }, headers: h, returnHeaders: true });
  } catch (err) {
    if (err instanceof APIError) {
      if (err.status === "UNAUTHORIZED") throw new ApiError(401, "invalid_credentials", "Email or password is wrong.");
      // admitOrRefuse: not an active console admin. Checked after the password, so it names no account to a stranger.
      if (err.status === "FORBIDDEN") throw new ApiError(403, "forbidden", err.message);
      if (err.status === "TOO_MANY_REQUESTS") throw new ApiError(429, "rate_limited", err.message);
    }
    throw err;
  }

  const renewed = deviceToken ? setCookieValue(result.headers.getSetCookie(), await trustCookieName()) : null;
  if (renewed && (!("twoFactorRedirect" in result.response) || !result.response.twoFactorRedirect)) {
    // A trusted device: the plugin kept the session and renewed the trust; auth.ts admitted the
    // sign-in (sign_in with mfa: "trusted_device"), exactly as after a code.
    await dropAuthCookies();
    const token = "token" in result.response ? result.response.token : null;
    const user = "user" in result.response ? result.response.user : null;
    if (!token || !user) throw new Error("A trusted sign-in came back without a session.");
    return { twoFactorRequired: false, ...(await signedIn(result.headers, token, user)), deviceToken: renewed, deviceTrustedUntil: await trustedUntil() };
  }

  if (!("twoFactorRedirect" in result.response) || !result.response.twoFactorRedirect) {
    // Two-step sign-in isn't set up: Better Auth made a full session. Delete it at once.
    const token = "token" in result.response ? result.response.token : null;
    if (token) await (await auth.$context).internalAdapter.deleteSession(token);
    const userId = "user" in result.response ? result.response.user.id : null;
    await recordSecurityEventSafely({ event: "sign_in_refused", userId, headers: await headers(), detail: { reason: "mfa_setup_required" } });
    await dropAuthCookies();
    throw new ApiError(403, "mfa_setup_required", SETUP_ON_WEB);
  }

  const challenge = setCookieValue(result.headers.getSetCookie(), await challengeCookieName());
  await dropAuthCookies();
  if (!challenge) throw new Error("Two-step sign-in started without a challenge cookie: has the two-factor plugin changed?");
  // The plugin's challenge lasts 10 minutes (twoFactorCookieMaxAge default).
  return { twoFactorRequired: true, challenge, challengeExpiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() };
}

/**
 * Code step: an authenticator code or a backup code against the challenge. Returns the session token,
 * and a device token when [trustDevice] was asked for with an authenticator code.
 */
export async function codeStep(kind: "totp" | "backup_code", challenge: string, code: string, trustDevice = false): Promise<SignedIn> {
  const h = await bareHeaders();
  h.set("cookie", `${await challengeCookieName()}=${challenge}`);
  // A backup code is the way back in after losing the authenticator, so it never trusts the phone.
  const trust = kind === "totp" && trustDevice;
  let result;
  try {
    result =
      kind === "totp"
        ? await auth.api.verifyTOTP({ body: { code, trustDevice: trust }, headers: h, returnHeaders: true })
        : await auth.api.verifyBackupCode({ body: { code, trustDevice: false, disableSession: false }, headers: h, returnHeaders: true });
  } catch (err) {
    await dropAuthCookies();
    throw codeError(err);
  }
  const deviceToken = trust ? setCookieValue(result.headers.getSetCookie(), await trustCookieName()) : null;
  await dropAuthCookies();

  const raw = result.response.token;
  if (!raw) throw new Error("The code was accepted without a session.");
  const session = await signedIn(result.headers, raw, result.response.user);
  if (!trust) return session;
  if (!deviceToken) throw new Error("The device was trusted without a trust_device cookie: has the two-factor plugin changed?");
  return { ...session, deviceToken, deviceTrustedUntil: await trustedUntil() };
}

/** The session a sign-in made, as the app gets it: the signed bearer token and when it ends. */
async function signedIn(headers: Headers, raw: string, user: { id: string; name: string; email: string }): Promise<SignedIn> {
  // The signed token from the bearer plugin; the unsigned one in the body isn't accepted (requireSignature).
  const token = headers.get(SESSION_TOKEN_HEADER);
  if (!token) throw new Error("The sign-in was accepted without a session token: is the bearer plugin on (CONSOLE_API_ENABLED)?");
  const [row] = await db.select({ expiresAt: sessionTable.expiresAt, createdAt: sessionTable.createdAt }).from(sessionTable).where(eq(sessionTable.token, raw));
  if (!row) throw new Error("The sign-in was accepted but no session row exists.");
  return { token, ...sessionTimes(row), user: { id: user.id, name: user.name, email: user.email } };
}

/** When a console session ends: idle expiry (refreshed with use) and the absolute cut from sign-in. */
export function sessionTimes(row: { expiresAt: Date; createdAt: Date }): { expiresAt: string; absoluteExpiresAt: string | null } {
  const absolute = sessionPolicy("console").absoluteMaxAge;
  return {
    expiresAt: row.expiresAt.toISOString(),
    absoluteExpiresAt: absolute === null ? null : new Date(row.createdAt.getTime() + absolute * 1000).toISOString(),
  };
}

/** The two-factor plugin's refusals as the API's codes (section 3 of the design). */
export function codeError(err: unknown): unknown {
  if (!(err instanceof APIError)) return err;
  const code = (err.body as { code?: string } | undefined)?.code;
  if (err.status === "TOO_MANY_REQUESTS") {
    // auth.ts refuses a locked account with the time left (MFA_LOCKED); the plugin's own refusal has none.
    const left = code === "MFA_LOCKED" ? Number(new Headers(err.headers).get("retry-after")) : NaN;
    if (Number.isFinite(left) && left > 0) return new ApiError(429, "mfa_locked", err.message, undefined, { "retry-after": String(left) });
    return new ApiError(429, "mfa_locked", LOCKED, undefined, { "retry-after": String(LOCKED_RETRY_AFTER_SECONDS) });
  }
  // admitOrRefuse after the code: disabled or not a console admin any more.
  if (err.status === "FORBIDDEN") return new ApiError(403, "forbidden", err.message);
  // Expired, already used, unknown, or out of tries on this challenge: start again from the password.
  if (code === "INVALID_TWO_FACTOR_COOKIE" || code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") return new ApiError(401, "challenge_expired", START_AGAIN);
  if (err.status === "UNAUTHORIZED" || err.status === "BAD_REQUEST") return new ApiError(401, "invalid_code", WRONG_CODE);
  return err;
}

