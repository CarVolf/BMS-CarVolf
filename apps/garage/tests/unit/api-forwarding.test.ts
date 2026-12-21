import { describe, expect, it } from "vitest";
import { apiForwardPrefix, apiOrigin } from "../../next.config";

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
