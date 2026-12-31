import { describe, expect, it } from "vitest";
import { apiRequestRoute } from "@bms-carvolf/authorization/surface";
import { apiOrigin, apiRewrite } from "../../next.config";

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
    const { source, destination } = apiRewrite("https://api.example.test");
    expect(source).toBe("/api/:path*");
    expect(destination).toBe("https://api.example.test/console/api/:path*");
    expect(apiRequestRoute("/console/api/auth/sign-in/email", { APP_SURFACE: "api" })).toEqual({ surface: "console", path: "/api/auth/sign-in/email" });
  });
});
