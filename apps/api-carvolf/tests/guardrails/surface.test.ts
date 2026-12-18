import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_ROOT, ROOT, sourceFiles } from "./files";

/*
 * One CarVolf-API deployment serves the garage and the console (APP_SURFACE=api). Which one a
 * request is for decides its auth instance, cookie names, secret and session rules, so:
 *
 * 1. Every exported handler runs inside a surface wrapper: surfaceRoute, or apiRoute /
 *    publicApiRoute / consoleRoute / publicConsoleRoute (which enter it in respond), or a factory
 *    built on them (checked by the v1 and console guardrails). A plain `export async function GET`
 *    would run with no surface, and currentSurface() would throw.
 * 2. Nothing reads the deployment's surface (appSurface) directly except
 *    packages/core/src/server/surface.ts, which falls back to it on single-surface deployments.
 */

// All of src/app: the /api endpoints plus the root route (src/app/route.ts).
const APP = path.join(ROOT, "src", "app");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const WRAPPERS = /=\s*(surfaceRoute|apiRoute|publicApiRoute|consoleRoute|publicConsoleRoute|jobCardStep|codeRoute)(<[^>]*>)?\(/;

const routes = sourceFiles(APP).filter((f) => path.basename(f) === "route.ts");

describe("guardrail: every CarVolf-API route runs as its request's surface", () => {
  it("finds the routes", () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it.each(routes.map((f) => [path.relative(ROOT, f), f]))("%s", (_name, file) => {
    const src = readFileSync(file, "utf8");
    for (const method of METHODS) {
      if (new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`).test(src)) throw new Error(`${method} is a plain function; wrap it in surfaceRoute.`);
      if (new RegExp(`export\\s*\\{[^}]*\\b${method}\\b`).test(src)) throw new Error(`${method} is re-exported; wrap it in surfaceRoute.`);
      const exported = src.match(new RegExp(`export\\s+const\\s+${method}\\s*=[^\\n]*`));
      if (exported) expect(exported[0], `${method} in ${path.relative(ROOT, file)}`).toMatch(WRAPPERS);
    }
  });
});

describe("guardrail: only server/surface.ts reads the deployment's surface", () => {
  const SURFACE_MODULE = path.join(CORE_ROOT, "src", "server", "surface.ts");
  const files = [...sourceFiles(path.join(ROOT, "src")), ...sourceFiles(path.join(CORE_ROOT, "src"))].filter((f) => f !== SURFACE_MODULE);

  it.each(files.map((f) => [path.relative(path.resolve(ROOT, "../.."), f), f]))("%s", (_name, file) => {
    expect(readFileSync(file, "utf8"), "use currentSurface() from @bms-carvolf/core/server/surface").not.toMatch(/\bappSurface\s*\(/);
  });
});
