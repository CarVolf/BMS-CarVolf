import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { apiRequestRoute } from "@bms-carvolf/authorization/surface";
import { apiOrigin, apiRewrites } from "../../next.config";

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

  it("forwards as the console, so the one API deployment knows whose request it is", () => {
    expect(apiRewrites("https://api.example.test")).toEqual([
      { source: "/api/:path*", destination: "https://api.example.test/console/api/:path*" },
      { source: "/admin/garages/export", destination: "https://api.example.test/console/api/files/admin/garages/export" },
      { source: "/admin/master/export/:kind", destination: "https://api.example.test/console/api/files/admin/master/export/:kind" },
      { source: "/admin/master/inventory/template", destination: "https://api.example.test/console/api/files/admin/master/inventory/template" },
    ]);
    expect(apiRequestRoute("/console/api/auth/sign-in/email", { APP_SURFACE: "api" })).toEqual({ surface: "console", path: "/api/auth/sign-in/email" });
  });

  it("has no route handlers of its own: a new one belongs in CarVolf-API", () => {
    expect(routeFiles(path.resolve(import.meta.dirname, "../../src/app"))).toEqual([]);
  });
});

/** Every route.ts under src/app. */
function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));
}
