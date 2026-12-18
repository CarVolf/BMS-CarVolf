import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /openapi.json, /docs and /docs/swagger-init.js: served only when API_DOCS_ENABLED (or dev), and
 * /docs gets its own CSP while every other path keeps default-src 'none'.
 */
const state = vi.hoisted(() => ({ enabled: false }));
vi.mock("@bms-carvolf/core/env", () => ({ apiDocsEnabled: () => state.enabled }));
vi.mock("@bms-carvolf/core/server/surface", () => ({ surfaceRoute: <T>(h: T) => h }));

const spec = (await import("@/app/openapi.json/route")).GET as () => Promise<Response>;
const docs = (await import("@/app/docs/route")).GET as () => Promise<Response>;
const init = (await import("@/app/docs/swagger-init.js/route")).GET as () => Promise<Response>;

describe("API docs routes", () => {
  beforeEach(() => {
    state.enabled = false;
  });

  it("answer 404 when switched off", async () => {
    for (const get of [spec, docs, init]) {
      const res = await get();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
    }
  });

  it("serve the spec, the page and its script when switched on", async () => {
    state.enabled = true;
    const s = await spec();
    expect(s.status).toBe(200);
    const body = await s.json();
    expect(body.openapi).toBe("3.1.0");
    expect(Object.keys(body.paths).length).toBeGreaterThan(70);

    const page = await docs();
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toMatch(/integrity="sha384-[A-Za-z0-9+/=]+"/);
    expect(html).not.toMatch(/<script>(?!<)/); // no inline script: the CSP doesn't allow one
    expect(html).toContain('src="/docs/swagger-init.js"');

    const js = await init();
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(await js.text()).toContain('url: "/openapi.json"');
  });
});

describe("security headers", () => {
  it("give /docs its own CSP, after the strict default, and only /docs", async () => {
    const { default: config, DOCS_CSP } = await import("../../next.config");
    const rules = await (config as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> }).headers();
    const cspFor = (source: string) => rules.filter((r) => r.source === source).flatMap((r) => r.headers.filter((h) => h.key === "Content-Security-Policy"));
    expect(cspFor("/:path*")[0].value).toMatch(/^default-src 'none'/);
    expect(rules.findIndex((r) => r.source === "/docs")).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
    expect(cspFor("/docs")[0].value).toBe(DOCS_CSP);
    expect(DOCS_CSP).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
  });
});
