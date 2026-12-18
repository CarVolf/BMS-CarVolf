import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { apiRequestRoute, isApiDeployment, routeFor, SURFACE_HEADER, type Surface } from "@bms-carvolf/authorization/surface";
import { sessionPolicy } from "@bms-carvolf/authorization/session-policy";

/** CarVolf support mode's cookie (SUPPORT_COOKIE in packages/core/src/server/auth/session.ts, which the proxy can't import). */
const SUPPORT_COOKIE = "cv_support";

const notFound = () => Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404, headers: { "cache-control": "private, no-store" } });

/**
 * Every request passes through here first.
 *
 * 1. Which surface it is (apiRequestRoute): the web apps forward under /garage or /console, the
 *    console mobile API is /api/console/..., everything else is garage. The answer goes in
 *    SURFACE_HEADER, always overwriting what the client sent, and the route wrappers
 *    (packages/core/src/server/surface.ts) run the handler as that surface: its own auth instance,
 *    cookie names, secret and session rules.
 * 2. For the cookie-session endpoints (notifications, backups), the checks apps/garage/src/proxy.ts
 *    made before they moved here: the surface's routing rules (the console serves garage endpoints
 *    only in support mode) and an optimistic "has a session cookie" check. It does NOT validate the
 *    session; the handlers do (packages/core/src/server/auth/session.ts).
 * 3. A prefixed path is served without its prefix (a rewrite, so the URL the client sees is unchanged).
 *
 * Browsers reach these endpoints through the web apps' forwarding, so redirects go to the surface's
 * web origin, never to this app's own host.
 */
export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const { surface, path } = apiRequestRoute(pathname);
  if (sessionChecked(path)) {
    const web = webOrigin(request, surface);
    const route = routeFor(surface, path, request.cookies.has(SUPPORT_COOKIE));
    if (route.kind === "not-found") return notFound();
    if (route.kind === "redirect") return NextResponse.redirect(new URL(route.to, web));
    if (!getSessionCookie(request, { cookiePrefix: sessionPolicy(surface).cookiePrefix })) {
      return NextResponse.redirect(new URL("/login", web));
    }
  }
  const headers = new Headers(request.headers);
  headers.set(SURFACE_HEADER, surface);
  if (path === pathname) return NextResponse.next({ request: { headers } });
  const url = request.nextUrl.clone();
  url.pathname = path;
  return NextResponse.rewrite(url, { request: { headers } });
}

/** The endpoints browsers call with a session cookie. Not: auth API, health, cron jobs (own secret), mobile APIs (bearer tokens). */
export function sessionChecked(path: string): boolean {
  const open = ["/api/auth", "/api/health", "/api/cron", "/api/v1", "/api/console/v1"];
  return path.startsWith("/api/") && !open.some((p) => path === p || path.startsWith(`${p}/`));
}

/** The web app people sign in on for this surface: its BETTER_AUTH_URL, or CONSOLE_APP_URL for console requests on CarVolf-API. */
export function webOrigin(request: Pick<NextRequest, "nextUrl">, surface: Surface, source: Record<string, string | undefined> = process.env): string {
  const configured = surface === "console" && isApiDeployment(source) ? source.CONSOLE_APP_URL : source.BETTER_AUTH_URL;
  try {
    if (configured) return new URL(configured).origin;
  } catch {
    // Fall through: env.ts refuses a malformed URL at startup anyway.
  }
  return request.nextUrl.origin;
}

export const config = {
  // Everything but Next's own assets: every request must get its surface header from here.
  matcher: ["/((?!_next/|favicon).*)"],
};
