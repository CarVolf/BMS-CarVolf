import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { appSurface, routeFor } from "@bms-carvolf/authorization/surface";
import { sessionPolicy } from "@bms-carvolf/authorization/session-policy";

/** CarVolf support mode's cookie (SUPPORT_COOKIE in src/server/auth/session.ts, which the proxy can't import). */
const SUPPORT_COOKIE = "cv_support";

/**
 * Optimistic check only: visitors with no session cookie go to /login.
 * It does NOT validate the session or permissions; src/server/auth/session.ts does.
 */
export function proxy(request: NextRequest) {
  // Which app this deployment is (src/lib/surface.ts): the garage app doesn't serve /admin; the
  // console serves garage pages only in support mode. The page guards enforce the same rules.
  const route = routeFor(appSurface(), request.nextUrl.pathname, request.cookies.has(SUPPORT_COOKIE));
  if (route.kind === "not-found") return NextResponse.rewrite(new URL("/__not-found", request.url));
  if (route.kind === "redirect") return NextResponse.redirect(new URL(route.to, request.url));
  // Each app has its own session cookie name (packages/authorization/src/session-policy.ts).
  if (!getSessionCookie(request, { cookiePrefix: sessionPolicy(appSurface()).cookiePrefix })) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  // Everything except public pages, auth API, the health check, cron jobs (own secret), the mobile APIs
  // (bearer tokens, checked by CarVolf-API, where every /api/* path is forwarded), static files,
  // brand assets and email artwork (email/: email apps fetch the illustrations and stripe signed out).
  // Security headers come from next.config.ts, so they reach excluded paths too.
  matcher: ["/((?!login|forgot-password|reset-password|set-password|no-access|v/|r/|pay/|unsubscribe|design-system|api/auth|api/health|api/cron/|api/v1/|api/console/v1/|_next/|brand/|email/|icon.png|apple-icon.png|favicon).*)"],
};
