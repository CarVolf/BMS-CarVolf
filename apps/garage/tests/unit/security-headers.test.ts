import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, securityHeaders } from "../../next.config";

const directives = (csp: string) => Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));

describe("security headers", () => {
  it("production CSP allows no remote scripts and locks framing, plugins, base and forms", () => {
    const d = directives(contentSecurityPolicy({ dev: false, https: true }));
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'self'"]);
    expect(d["form-action"]).toEqual(["'self'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["connect-src"]).toEqual(["'self'"]);
    expect(d["img-src"]).toContain("data:");
    // The one remote host: uploaded logos and covers in Vercel Blob, images only.
    expect(d["img-src"]).toEqual(["'self'", "data:", "blob:", "https://*.public.blob.vercel-storage.com"]);
    expect(d["upgrade-insecure-requests"]).toEqual([]);
    const rest = Object.fromEntries(Object.entries(d).filter(([k]) => k !== "img-src"));
    expect(Object.values(rest).flat().join(" ")).not.toMatch(/unsafe-eval|https?:\/\/|\*/);
  });

  it("adds the Sentry ingest origin only when a DSN is set, and eval/websockets only in dev", () => {
    const withSentry = directives(contentSecurityPolicy({ dev: false, https: true, sentryDsn: "https://abc123@o42.ingest.sentry.io/7" }));
    expect(withSentry["connect-src"]).toEqual(["'self'", "https://o42.ingest.sentry.io"]);
    const dev = directives(contentSecurityPolicy({ dev: true, https: false }));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(dev["connect-src"]).toContain("ws:");
    expect(dev["upgrade-insecure-requests"]).toBeUndefined();
  });

  it("lets the console load pictures, and nothing else, from the garage app: email previews use them", () => {
    const off = directives(contentSecurityPolicy({ dev: false, https: true }));
    const on = directives(contentSecurityPolicy({ dev: false, https: true, garageAppUrl: "https://garage.carvolf.com/" }));
    expect(on).toEqual({ ...off, "img-src": [...off["img-src"]!, "https://garage.carvolf.com"] });
  });

  it("sends HSTS only from a production https origin", () => {
    const keys = (o: Parameters<typeof securityHeaders>[0]) => securityHeaders(o).map((h) => h.key);
    expect(keys({ dev: false, prod: true, https: true })).toContain("Strict-Transport-Security");
    expect(securityHeaders({ dev: false, prod: true, https: true }).find((h) => h.key === "Strict-Transport-Security")?.value).toBe("max-age=31536000; includeSubDomains");
    expect(keys({ dev: false, prod: true, https: false })).not.toContain("Strict-Transport-Security");
    expect(keys({ dev: true, prod: false, https: false })).not.toContain("Strict-Transport-Security");
    const h = Object.fromEntries(securityHeaders({ dev: false, prod: true, https: true }).map((x) => [x.key, x.value]));
    expect(h).toMatchObject({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    expect(h["Permissions-Policy"]).toContain("camera=(self)");
    expect(h["Permissions-Policy"]).toContain("geolocation=()");
    expect(h["Permissions-Policy"]).toContain("microphone=()");
  });
});
