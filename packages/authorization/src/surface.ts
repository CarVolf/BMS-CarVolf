/**
 * Which app this deployment serves. The garage app and the CarVolf console are separate Vercel
 * projects built from the same code; APP_SURFACE tells them apart:
 *
 *   garage   garage.carvolf.com: the garage app. /admin is not served; console admins can't sign in.
 *   console  the CarVolf console: /admin and its sign-in. Garage pages open only in support mode;
 *            garage staff can't sign in.
 *   all      local development and tests: both apps on one server (the old behaviour).
 *   api      CarVolf-API (CarVolf/API-CarVolf) serving BOTH surfaces from one deployment. "api" is not a
 *            surface: each request belongs to garage or console (apiRequestRoute), and the server code
 *            reads it per request (currentSurface in packages/core). appSurface() refuses to answer.
 *
 * Production must set garage, console or api (packages/core/src/env.ts). Pure, so the proxy, the auth hooks and the
 * page guards share one set of rules, and tests cover them directly.
 */
export const SURFACES = ["garage", "console", "all"] as const;
export type Surface = (typeof SURFACES)[number];

export function appSurface(source: Record<string, string | undefined> = process.env): Surface {
  const v = source.APP_SURFACE?.trim();
  // Never fall back to "all" (local development: no sign-in restrictions) on the API deployment.
  if (v === "api") throw new Error("APP_SURFACE=api serves both surfaces: read the request's surface (currentSurface in @bms-carvolf/core), not the deployment's.");
  return v === "garage" || v === "console" ? v : "all";
}

/** Whether this deployment is CarVolf-API serving both surfaces (APP_SURFACE=api). */
export function isApiDeployment(source: Record<string, string | undefined> = process.env): boolean {
  return source.APP_SURFACE?.trim() === "api";
}

/**
 * The request header that carries a request's surface inside CarVolf-API. Only the API app's proxy
 * sets it, always overwriting whatever the client sent; route wrappers read it.
 */
export const SURFACE_HEADER = "x-carvolf-surface";

/**
 * The path prefixes the web apps forward /api/* under (garage: /garage/api/..., console:
 * /console/api/...), so CarVolf-API knows whose request it is whatever the path below says.
 */
export const SURFACE_PREFIXES = { garage: "/garage", console: "/console" } as const;

/**
 * For CarVolf-API: which surface a request belongs to, and the path to serve.
 *
 *   /garage/api/...        garage  (the garage web app's forwarding); served as /api/...
 *   /console/api/...       console (the console web app's forwarding); served as /api/...
 *   /api/console/...       console (the console mobile API, called directly)
 *   anything else          garage  (the garage mobile API, crons, health)
 *
 * A prefix always wins: /garage/api/console/v1 is a garage request, so the console API can't be
 * reached through the garage web app's domain (the console handler answers it 404).
 * On a single-surface deployment (garage, console, all) the surface is the deployment's and only the
 * prefix is removed, so the web apps forward the same way to either kind of deployment.
 */
export function apiRequestRoute(path: string, source: Record<string, string | undefined> = process.env): { surface: Surface; path: string } {
  const strip = (prefix: string) => (path === prefix || path.startsWith(`${prefix}/`) ? path.slice(prefix.length) || "/" : null);
  const garage = strip(SURFACE_PREFIXES.garage);
  const consolePath = strip(SURFACE_PREFIXES.console);
  const inner = garage ?? consolePath ?? path;
  if (!isApiDeployment(source)) return { surface: appSurface(source), path: inner };
  if (garage !== null) return { surface: "garage", path: inner };
  if (consolePath !== null) return { surface: "console", path: inner };
  const console = inner === "/api/console" || inner.startsWith("/api/console/");
  return { surface: console ? "console" : "garage", path: inner };
}

/** A surface header's value, or null if it isn't garage or console. */
export function parseSurface(value: string | null | undefined): "garage" | "console" | null {
  return value === "garage" || value === "console" ? value : null;
}

export const isConsolePath = (path: string) => path === "/admin" || path.startsWith("/admin/");

/** Pages and endpoints both apps serve: sign-in, password pages, health, auth API. */
// "/two-factor": the console's two-step sign-in set-up, the one page open before it's done.
const SHARED_PREFIXES = ["/login", "/forgot-password", "/reset-password", "/set-password", "/change-password", "/two-factor", "/no-access", "/api/auth", "/api/health", "/api/cron/"];
const isShared = (path: string) => SHARED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));

export type RouteDecision = { kind: "pass" } | { kind: "redirect"; to: string } | { kind: "not-found" };

/**
 * Where a request may go on this surface, before any sign-in check. `inSupport` is whether the
 * CarVolf support cookie is present (the page guards re-check it against the live admin record).
 */
export function routeFor(surface: Surface, path: string, inSupport: boolean): RouteDecision {
  if (surface === "all") return { kind: "pass" };
  if (surface === "garage") return isConsolePath(path) ? { kind: "not-found" } : { kind: "pass" };
  // console
  // "/" picks the person's home: the garage in support mode (Open Garage lands there), else the console.
  if (path === "/") return inSupport ? { kind: "pass" } : { kind: "redirect", to: "/admin" };
  if (isConsolePath(path) || isShared(path) || inSupport) return { kind: "pass" };
  return { kind: "redirect", to: "/admin" };
}

export const NO_GARAGE_ACCESS = "This account has no garage access. Ask your Garage Admin to add you as staff.";
export const GARAGE_ONLY = "This page is for CarVolf staff. Sign in at your garage's CarVolf Garage page.";

/** What a person may sign in to, read live from the database after their password is checked. */
export type SignInAccess = {
  /** Their console admin record's status, or null when they have none. */
  consoleAdmin: "active" | "invited" | "disabled" | null;
  /** An active staff record in a garage that hasn't been deleted. */
  garageStaff: boolean;
};

/**
 * Who may sign in here. Access to each app is provisioned separately and never implied by the
 * other (G3, docs/security/rbac-permission-matrix.md): the garage app needs an active staff
 * record, the console an active console admin record. Someone with both signs in to each app on
 * its own, with a separate session. Checked after the password, so a refusal never tells a stranger
 * which emails have accounts; the garage refusal reads the same for an admin as for anyone else.
 */
export function signInRefusal(surface: Surface, access: SignInAccess): string | null {
  if (surface === "garage") return access.garageStaff ? null : NO_GARAGE_ACCESS;
  if (surface === "console") return access.consoleAdmin === "active" ? null : GARAGE_ONLY;
  return null;
}
