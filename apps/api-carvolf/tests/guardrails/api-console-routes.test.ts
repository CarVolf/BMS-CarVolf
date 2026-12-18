import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, sourceFiles } from "./files";

/*
 * CarVolf Console app API (docs/architecture/console-mobile-api.md, section 9): every handler under
 * /api/console/v1 is made by consoleRoute or publicConsoleRoute (src/server/api/console-handler.ts).
 * That wrapper holds the on/off switch, the bearer-only rule (no cookies, so no CSRF), the
 * console-admin and area checks and the rate limit; a route that exports a plain function would skip
 * them all. The console's read queries don't check access themselves, so every consoleRoute names
 * its area explicitly (null only where any console admin may call it). publicConsoleRoute is for the
 * sign-in steps only.
 */

const V1 = path.join(ROOT, "src", "app", "api", "console", "v1");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** Routes with no session yet. */
const PUBLIC_ROUTES = new Set(["auth/sign-in", "auth/two-factor/totp", "auth/two-factor/backup-code"].map((r) => path.join(V1, r, "route.ts")));
/** Routes any console admin may call (area: null). Anything else must name an area. */
const ANY_ADMIN_ROUTES = new Set(["me", "overview", "auth/sign-out"].map((r) => path.join(V1, r, "route.ts")));
/** Route factories that return publicConsoleRoute(...) themselves; each is checked below. */
const FACTORIES: Record<string, string> = { codeRoute: path.join(V1, "auth", "two-factor", "code-route.ts") };

const routes = sourceFiles(V1).filter((f) => path.basename(f) === "route.ts");

describe("guardrail: /api/console/v1 routes go through the console API wrapper", () => {
  it.each(Object.entries(FACTORIES))("route factory %s returns publicConsoleRoute", (name, file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(new RegExp(`export function ${name}\\b[\\s\\S]*?return publicConsoleRoute(<[^>]*>)?\\(`));
  });

  it("finds the console routes", () => {
    expect(routes.length).toBeGreaterThan(0);
  });

  it.each(routes.map((f) => [path.relative(ROOT, f), f]))("%s", (_name, file) => {
    const src = readFileSync(file, "utf8");
    const allowed = PUBLIC_ROUTES.has(file)
      ? new RegExp(`=\\s*(publicConsoleRoute|${Object.keys(FACTORIES).join("|")})(<[^>]*>)?\\(`)
      : ANY_ADMIN_ROUTES.has(file)
        ? /=\s*consoleRoute(<[^>]*>)?\(\{\s*area:\s*null\b/
        : /=\s*consoleRoute(<[^>]*>)?\(\{\s*area:\s*"[a-z_]+"/;
    let found = 0;
    for (const method of METHODS) {
      if (new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`).test(src)) throw new Error(`${method} is a plain function; wrap it in consoleRoute.`);
      const exported = src.match(new RegExp(`export\\s+const\\s+${method}\\s*=[^\\n]*`));
      if (exported) {
        found += 1;
        expect(exported[0], `${method} in ${path.relative(ROOT, file)}`).toMatch(allowed);
      }
    }
    expect(found, "exports at least one handler").toBeGreaterThan(0);
  });
});
