import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy, sessionChecked, webOrigin } from "@/proxy";

const WEB = "https://garage.example.test";
const CONSOLE_WEB = "https://console.example.test";
const SAVED = { ...process.env };

afterEach(() => {
  for (const key of ["APP_SURFACE", "BETTER_AUTH_URL", "CONSOLE_APP_URL"]) {
    if (SAVED[key] === undefined) delete process.env[key];
    else process.env[key] = SAVED[key];
  }
});

function call(path: string, opts: { surface: string; cookie?: string; headers?: Record<string, string> }) {
  process.env.APP_SURFACE = opts.surface;
  process.env.BETTER_AUTH_URL = WEB;
  process.env.CONSOLE_APP_URL = CONSOLE_WEB;
  const headers = new Headers({ ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers });
  return proxy(new NextRequest(`https://api.example.test${path}`, { headers }));
}

/** The request headers the proxy hands on to the handler (Next's x-middleware-request-* convention). */
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe("api proxy: cookie endpoint checks (as the garage proxy made them)", () => {
  it("sends a visitor with no session cookie to the web app's sign-in page, not this host's", () => {
    const res = call("/api/notifications", { surface: "garage" });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${WEB}/login`);
  });

  it("lets a request with the garage session cookie through", () => {
    const res = call("/api/notifications", { surface: "garage", cookie: "__Secure-cvbms-garage.session_token=abc" });
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("keeps the console's rule: garage endpoints only in support mode, redirected to the console home", () => {
    const res = call("/api/notifications", { surface: "console", cookie: "__Secure-cvbms-console.session_token=abc" });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${WEB}/admin`);
  });

  it("checks only the cookie endpoints", () => {
    expect(sessionChecked("/api/notifications")).toBe(true);
    expect(sessionChecked("/api/backup/x/download")).toBe(true);
    for (const p of ["/api/auth/sign-in/email", "/api/health", "/api/cron/garage-backups", "/api/v1/me", "/api/console/v1/me"]) expect(sessionChecked(p)).toBe(false);
  });

  it("falls back to the request origin when the configured URL is missing or malformed", () => {
    const req = new NextRequest("http://localhost:6003/api/notifications");
    expect(webOrigin(req, "garage", {})).toBe("http://localhost:6003");
    expect(webOrigin(req, "garage", { BETTER_AUTH_URL: "not a url" })).toBe("http://localhost:6003");
    expect(webOrigin(req, "garage", { BETTER_AUTH_URL: `${WEB}/some/path` })).toBe(WEB);
  });
});

describe("api proxy on CarVolf-API (APP_SURFACE=api, both surfaces)", () => {
  it("marks garage requests, overwriting a surface header the client sent", () => {
    const res = call("/api/v1/me", { surface: "api", headers: { "x-carvolf-surface": "console" } });
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(res, "x-carvolf-surface")).toBe("garage");
  });

  it("marks the console mobile API as console without rewriting it", () => {
    const res = call("/api/console/v1/me", { surface: "api" });
    expect(forwarded(res, "x-carvolf-surface")).toBe("console");
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("serves the web apps' forwarded paths without their prefix", () => {
    const consoleRes = call("/console/api/auth/get-session?x=1", { surface: "api" });
    expect(forwarded(consoleRes, "x-carvolf-surface")).toBe("console");
    expect(consoleRes.headers.get("x-middleware-rewrite")).toBe("https://api.example.test/api/auth/get-session?x=1");
    const garageRes = call("/garage/api/console/v1/me", { surface: "api" });
    expect(forwarded(garageRes, "x-carvolf-surface")).toBe("garage");
    expect(garageRes.headers.get("x-middleware-rewrite")).toBe("https://api.example.test/api/console/v1/me");
  });

  it("redirects console browsers to the console web app", () => {
    const res = call("/console/api/notifications", { surface: "api", cookie: "__Secure-cvbms-console.session_token=abc" });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${CONSOLE_WEB}/admin`);
    expect(call("/console/api/notifications", { surface: "api" }).headers.get("location")).toBe(`${CONSOLE_WEB}/admin`);
    expect(call("/garage/api/notifications", { surface: "api" }).headers.get("location")).toBe(`${WEB}/login`);
  });

  it("does not let a garage cookie pass the console's check", () => {
    const res = call("/console/api/notifications", { surface: "api", cookie: "__Secure-cvbms-garage.session_token=abc; cv_support=1" });
    expect(res.headers.get("location")).toBe(`${CONSOLE_WEB}/login`);
  });
});
