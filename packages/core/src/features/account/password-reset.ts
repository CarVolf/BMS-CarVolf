import { createHash } from "node:crypto";

/*
 * Self-service password reset (Forgot Password). The link carries a one-time token; only its
 * SHA-256 is stored, in Better Auth's verification table, under its own identifier so it never
 * touches a pending invite (staff-invite:…, which garage and console invites share).
 * Better Auth's own reset endpoints stay disabled (src/server/auth/auth.ts): this flow consumes the
 * token atomically, ends every session and trusted device, and writes the audit trail.
 */

/** A reset link works once, for 30 minutes. */
export const RESET_TTL_MS = 30 * 60 * 1000;

export const resetIdentifier = (userId: string) => `password-reset:${userId}`;

export function resetPasswordUrl(origin: string, token: string, userId: string): string {
  const url = new URL("/reset-password", origin);
  url.searchParams.set("token", token);
  url.searchParams.set("uid", userId);
  return url.toString();
}

/** Key for the per-account request limit: a hash, so the rate_limit table never holds addresses. */
export function resetEmailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex").slice(0, 40);
}

type ResetEnv = { NODE_ENV?: string; RESEND_API_KEY?: string; EMAIL_FROM?: string };

/**
 * Whether people can reset their own password here. It needs email: in production both
 * RESEND_API_KEY and EMAIL_FROM must hold a value (blank counts as missing). Outside production the
 * sender writes emails to .emails/, so the flow is always on. While it is off, the login form says
 * to ask an admin, and both pages and actions refuse.
 */
export function selfServiceResetAvailable(source: ResetEnv = process.env): boolean {
  if (source.NODE_ENV !== "production") return true;
  return Boolean(source.RESEND_API_KEY?.trim() && source.EMAIL_FROM?.trim());
}

/** Who to ask when self-service reset is off, or when a link has run out. */
export function resetHelpText(surface: "garage" | "console" | "all"): string {
  return surface === "console" ? "Ask a CarVolf Super Admin to reset access." : "Ask your Garage Admin to reset access.";
}
