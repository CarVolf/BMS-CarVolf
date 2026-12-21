import { describe, expect, it } from "vitest";
import { apiRequestRoute, appSurface, GARAGE_ONLY, isApiDeployment, NO_GARAGE_ACCESS, parseSurface, routeFor, signInRefusal } from "@bms-carvolf/authorization/surface";

describe("app surface", () => {
  it("reads APP_SURFACE, defaulting to both apps on one server", () => {
    expect(appSurface({ APP_SURFACE: "console" })).toBe("console");
    expect(appSurface({ APP_SURFACE: " garage " })).toBe("garage");
    expect(appSurface({})).toBe("all");
    expect(appSurface({ APP_SURFACE: "admin" })).toBe("all");
  });

  it("garage app: no console pages; everything else passes to the sign-in check", () => {
    expect(routeFor("garage", "/admin", false)).toEqual({ kind: "not-found" });
    expect(routeFor("garage", "/admin/garages/123", true)).toEqual({ kind: "not-found" });
    expect(routeFor("garage", "/administration", false)).toEqual({ kind: "pass" });
    expect(routeFor("garage", "/invoices", false)).toEqual({ kind: "pass" });
  });

  it("console: opens on /admin; garage pages only in support mode", () => {
    expect(routeFor("console", "/", false)).toEqual({ kind: "redirect", to: "/admin" });
    expect(routeFor("console", "/", true)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/admin/users", false)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/login", false)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/set-password", false)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/forgot-password", false)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/reset-password", false)).toEqual({ kind: "pass" });
    expect(routeFor("console", "/invoices", false)).toEqual({ kind: "redirect", to: "/admin" });
    expect(routeFor("console", "/invoices", true)).toEqual({ kind: "pass" });
  });

  it("all: both apps, as before", () => {
    expect(routeFor("all", "/admin", false)).toEqual({ kind: "pass" });
    expect(routeFor("all", "/invoices", false)).toEqual({ kind: "pass" });
  });

  const access = (consoleAdmin: "active" | "invited" | "disabled" | null, garageStaff: boolean) => ({ consoleAdmin, garageStaff });

  it("garage sign-in needs an active staff record, whatever the console record says", () => {
    expect(signInRefusal("garage", access(null, true))).toBeNull();
    expect(signInRefusal("garage", access("active", true))).toBeNull();
    expect(signInRefusal("garage", access(null, false))).toBe(NO_GARAGE_ACCESS);
    // A console admin gets no garage access from that alone, and the refusal doesn't say they're an admin.
    expect(signInRefusal("garage", access("active", false))).toBe(NO_GARAGE_ACCESS);
  });

  it("console sign-in needs an active console admin record, whatever the garage record says", () => {
    expect(signInRefusal("console", access("active", false))).toBeNull();
    expect(signInRefusal("console", access("active", true))).toBeNull();
    expect(signInRefusal("console", access("invited", true))).toBe(GARAGE_ONLY);
    expect(signInRefusal("console", access("disabled", true))).toBe(GARAGE_ONLY);
    // A Garage Admin gets no console access from that alone.
    expect(signInRefusal("console", access(null, true))).toBe(GARAGE_ONLY);
    expect(signInRefusal("all", access(null, false))).toBeNull();
  });
});

describe("CarVolf-API: one deployment, both surfaces", () => {
  it("never answers 'all' for the API deployment", () => {
    expect(() => appSurface({ APP_SURFACE: "api" })).toThrow(/currentSurface/);
    expect(isApiDeployment({ APP_SURFACE: " api " })).toBe(true);
    expect(isApiDeployment({ APP_SURFACE: "garage" })).toBe(false);
  });

  it("picks the surface from the path on the API deployment", () => {
    const api = { APP_SURFACE: "api" };
    expect(apiRequestRoute("/api/v1/me", api)).toEqual({ surface: "garage", path: "/api/v1/me" });
    expect(apiRequestRoute("/api/auth/sign-in/email", api)).toEqual({ surface: "garage", path: "/api/auth/sign-in/email" });
    expect(apiRequestRoute("/api/console/v1/me", api)).toEqual({ surface: "console", path: "/api/console/v1/me" });
    expect(apiRequestRoute("/console/api/auth/sign-in/email", api)).toEqual({ surface: "console", path: "/api/auth/sign-in/email" });
    expect(apiRequestRoute("/console/api/v1/me", api)).toEqual({ surface: "console", path: "/api/v1/me" });
    expect(apiRequestRoute("/console", api)).toEqual({ surface: "console", path: "/" });
    expect(apiRequestRoute("/garage/api/notifications", api)).toEqual({ surface: "garage", path: "/api/notifications" });
    // The prefix wins: the console API can't be reached through the garage web app's forwarding.
    expect(apiRequestRoute("/garage/api/console/v1/me", api)).toEqual({ surface: "garage", path: "/api/console/v1/me" });
    // Look-alikes stay garage.
    expect(apiRequestRoute("/garages/api/x", api)).toEqual({ surface: "garage", path: "/garages/api/x" });
    expect(apiRequestRoute("/consoles/api/x", api)).toEqual({ surface: "garage", path: "/consoles/api/x" });
    expect(apiRequestRoute("/api/consolex", api)).toEqual({ surface: "garage", path: "/api/consolex" });
  });

  it("keeps a single-surface deployment's own surface and only strips the prefix", () => {
    expect(apiRequestRoute("/console/api/auth/x", { APP_SURFACE: "console" })).toEqual({ surface: "console", path: "/api/auth/x" });
    expect(apiRequestRoute("/api/console/v1/me", { APP_SURFACE: "garage" })).toEqual({ surface: "garage", path: "/api/console/v1/me" });
    expect(apiRequestRoute("/api/v1/me", {})).toEqual({ surface: "all", path: "/api/v1/me" });
    expect(apiRequestRoute("/garage/api/v1/me", { APP_SURFACE: "garage" })).toEqual({ surface: "garage", path: "/api/v1/me" });
  });

  it("accepts only garage or console in the surface header", () => {
    expect(parseSurface("garage")).toBe("garage");
    expect(parseSurface("console")).toBe("console");
    for (const v of ["all", "api", "", null, undefined, "Console"]) expect(parseSurface(v)).toBeNull();
  });
});
