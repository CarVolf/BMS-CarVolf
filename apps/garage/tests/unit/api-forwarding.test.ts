import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { apiForwardPrefix, apiOrigin, apiRewrites, FILE_ROUTES } from "../../next.config";

/* Every /api/* endpoint lives in CarVolf-API (CarVolf/API-CarVolf); this app forwards /api/* to API_ORIGIN (next.config.ts). */
describe("API_ORIGIN for the /api/* forwarding", () => {
  it("defaults to the local API dev server outside production", () => {
    expect(apiOrigin({}, false)).toBe("http://localhost:6003");
  });

  it("refuses a production build without it, so /api/* can't silently disappear", () => {
    expect(() => apiOrigin({}, true)).toThrow(/API_ORIGIN is not set/);
    expect(() => apiOrigin({ API_ORIGIN: "  " }, true)).toThrow(/API_ORIGIN is not set/);
  });

  it("takes an origin only, https in production", () => {
    expect(apiOrigin({ API_ORIGIN: "https://api.example.test" }, true)).toBe("https://api.example.test");
    expect(apiOrigin({ API_ORIGIN: "https://api.example.test/" }, true)).toBe("https://api.example.test");
    expect(() => apiOrigin({ API_ORIGIN: "https://api.example.test/api" }, true)).toThrow(/origin only/);
    expect(() => apiOrigin({ API_ORIGIN: "http://api.example.test" }, true)).toThrow(/https/);
    expect(apiOrigin({ API_ORIGIN: "http://localhost:6003" }, true)).toBe("http://localhost:6003");
  });

  it("forwards under the app's own prefix, so the one API deployment knows whose request it is", () => {
    expect(apiForwardPrefix({ APP_SURFACE: "garage" }, false)).toBe("/garage");
    expect(apiForwardPrefix({ APP_SURFACE: " console " }, false)).toBe("/console");
    expect(apiForwardPrefix({}, false)).toBe("");
    expect(apiForwardPrefix({ APP_SURFACE: "all" }, false)).toBe("");
    expect(() => apiForwardPrefix({}, true)).toThrow(/APP_SURFACE/);
    expect(() => apiForwardPrefix({ APP_SURFACE: "api" }, true)).toThrow(/APP_SURFACE/);
    expect(apiForwardPrefix({ APP_SURFACE: "console" }, true)).toBe("/console");
  });
});

/** Every route.ts under src/app. */
function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));
}

describe("downloads, uploads and files beside a page", () => {
  it("are forwarded to /api/files under the app's prefix, with the page keeping its address", () => {
    const rewrites = apiRewrites("https://api.example.test", "/garage");
    expect(rewrites[0]).toEqual({ source: "/api/:path*", destination: "https://api.example.test/garage/api/:path*" });
    expect(rewrites).toContainEqual({ source: "/customers/export", destination: "https://api.example.test/garage/api/files/customers/export" });
    expect(rewrites).toContainEqual({ source: "/reports/:report/export", destination: "https://api.example.test/garage/api/files/reports/:report/export" });
    expect(rewrites).toHaveLength(FILE_ROUTES.length + 1);
  });

  it("this app has no route handlers of its own: a new one belongs in CarVolf-API", () => {
    expect(routeFiles(path.resolve(import.meta.dirname, "../../src/app"))).toEqual([]);
  });
});
