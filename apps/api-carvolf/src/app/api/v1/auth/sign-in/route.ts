import { cookies, headers } from "next/headers";
import { eq } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { session } from "@bms-carvolf/database/schema";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { ApiError, ok, publicApiRoute, rateLimited, readJson } from "@bms-carvolf/core/server/api/handler";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { SESSION_TOKEN_HEADER, withoutCookies } from "@bms-carvolf/core/server/auth/bearer";
import { db } from "@bms-carvolf/core/server/db";
import { limitByIp, RATE_LIMITS } from "@bms-carvolf/core/server/rate-limit";

const signInSchema = z.object({
  email: z.email("Enter your email address.").trim().toLowerCase().max(254),
  password: z.string().min(1, "Enter your password.").max(200),
});

/**
 * POST /api/v1/auth/sign-in: { email, password } → { token, expiresAt, user }.
 * Runs Better Auth's own sign-in, so the per-account limit, the audit trail and the garage-staff-only
 * rule (admitOrRefuse in src/server/auth/auth.ts) all apply. Better Auth's per-IP limit covers HTTP
 * requests only, so this route sets its own.
 */
export const POST = publicApiRoute(async (request) => {
  const limited = await limitByIp("mobile-sign-in", RATE_LIMITS.mobileSignInIp);
  if (!limited.allowed) return rateLimited(limited, "Too many sign-in attempts. Wait a minute and try again.");

  const parsed = signInSchema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the highlighted fields.", fieldErrorsFrom(parsed.error));

  let result;
  try {
    result = await auth.api.signInEmail({ body: parsed.data, headers: withoutCookies(await headers()), returnHeaders: true });
  } catch (err) {
    if (err instanceof APIError) {
      if (err.status === "UNAUTHORIZED") throw new ApiError(401, "invalid_credentials", "Email or password is wrong.");
      // admitOrRefuse: not active staff of any garage. Its message says why.
      if (err.status === "FORBIDDEN") throw new ApiError(403, "forbidden", err.message);
      if (err.status === "TOO_MANY_REQUESTS") throw new ApiError(429, "rate_limited", err.message);
    }
    throw err;
  }

  const authContext = await auth.$context;
  const jar = await cookies();
  if ("twoFactorRedirect" in result.response && result.response.twoFactorRedirect) {
    // Password right, and the account signs in with a code too. The app can't send the code yet, so
    // no session exists; drop the plugin's challenge cookie, which only a browser could use.
    jar.delete(authContext.createAuthCookie("two_factor").name);
    throw new ApiError(403, "two_factor_required", "This account uses two-step sign-in, which the app doesn't support yet. Sign in on the web.");
  }

  // The signed token from the bearer plugin; the unsigned one in the body isn't accepted (requireSignature).
  const token = result.headers.get(SESSION_TOKEN_HEADER);
  if (!token) throw new Error("Sign-in succeeded without a session token: is the bearer plugin installed?");
  const [row] = await db.select({ expiresAt: session.expiresAt }).from(session).where(eq(session.token, result.response.token));

  // nextCookies() also set the browser session cookie on this response; the app uses the token only.
  const names = authContext.authCookies;
  for (const name of [names.sessionToken.name, names.sessionData.name, names.dontRememberToken.name]) jar.delete(name);

  const { user } = result.response;
  return ok({ token, expiresAt: row?.expiresAt.toISOString() ?? null, user: { id: user.id, name: user.name, email: user.email } });
});
