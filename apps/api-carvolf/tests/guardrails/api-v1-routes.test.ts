import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_ROOT, ROOT, sourceFiles } from "./files";

/*
 * Mobile API (docs/architecture/mobile-api-v1.md): every handler under /api/v1 is made by apiRoute
 * or publicApiRoute (src/server/api/handler.ts). That wrapper is where the on/off switch, the
 * bearer-only rule (no cookies, so no CSRF), the account checks and the rate limit live; a route
 * that exports a plain function would skip all of them. publicApiRoute is for sign-in only.
 */

const V1 = path.join(ROOT, "src", "app", "api", "v1");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PUBLIC_ROUTES = new Set([path.join(V1, "auth", "sign-in", "route.ts")]);
/** Route factories that return apiRoute(...) themselves; each is checked below. */
const FACTORIES: Record<string, string> = { jobCardStep: path.join(CORE_ROOT, "src", "features", "job-sheets", "api-actions.ts") };

const routes = sourceFiles(V1).filter((f) => path.basename(f) === "route.ts");

describe("guardrail: /api/v1 routes go through the API wrapper", () => {
  it.each(Object.entries(FACTORIES))("route factory %s returns apiRoute", (name, file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(new RegExp(`export function ${name}\\b[\\s\\S]*?return apiRoute(<[^>]*>)?\\(`));
  });

  it("finds the v1 routes", () => {
    expect(routes.length).toBeGreaterThan(0);
  });

  it.each(routes.map((f) => [path.relative(ROOT, f), f]))("%s", (_name, file) => {
    const src = readFileSync(file, "utf8");
    const allowed = PUBLIC_ROUTES.has(file) ? /=\s*publicApiRoute\(/ : new RegExp(`=\\s*(apiRoute|${Object.keys(FACTORIES).join("|")})(<[^>]*>)?\\(`);
    for (const method of METHODS) {
      if (new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`).test(src)) throw new Error(`${method} is a plain function; wrap it in apiRoute.`);
      const exported = src.match(new RegExp(`export\\s+const\\s+${method}\\s*=[^\\n]*`));
      if (exported) expect(exported[0], `${method} in ${path.relative(ROOT, file)}`).toMatch(allowed);
    }
  });
});
