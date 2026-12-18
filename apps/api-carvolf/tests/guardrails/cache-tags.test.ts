import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_ROOT, ROOT, sourceFiles } from "./files";

/*
 * Next's updateTag works only in Server Actions: in a route handler it throws, after the write has
 * already committed, so the client sees an error for a change that was saved. Core actions run in
 * both (the web apps' forms and these routes), so no module a route can reach may call updateTag
 * itself: it calls clearCacheTag or updateGarageTags (packages/core/src/server/cache-tags.ts), which
 * expire the tag instead inside a route handler.
 */

const SRC = path.join(ROOT, "src");
const CORE_SRC = path.join(CORE_ROOT, "src");
const CACHE_TAGS = path.join(CORE_SRC, "server", "cache-tags.ts");

const fileAt = (base: string) => [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find((c) => existsSync(c) && statSync(c).isFile());
function resolve(from: string, spec: string): string | undefined {
  if (spec.startsWith("@bms-carvolf/core/")) return fileAt(path.join(CORE_SRC, spec.slice("@bms-carvolf/core/".length)));
  if (spec.startsWith("@/")) return fileAt(path.join(SRC, spec.slice(2)));
  if (spec.startsWith(".")) return fileAt(path.resolve(path.dirname(from), spec));
  return undefined;
}

/** Every module the route handlers import, directly or not (this app's and core's). */
function reachable(): string[] {
  const seen = new Set<string>();
  const stack = sourceFiles(path.join(SRC, "app", "api")).filter((f) => path.basename(f) === "route.ts");
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, "utf8").matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
      const target = resolve(file, m[1]!);
      if (target && !seen.has(target)) stack.push(target);
    }
  }
  return [...seen];
}

describe("guardrail: nothing a route handler runs calls updateTag directly", () => {
  const files = reachable();

  it("follows the routes into core", () => {
    expect(files.some((f) => f.startsWith(CORE_SRC))).toBe(true);
    expect(files).toContain(path.join(CORE_SRC, "features", "platform", "masters", "server.ts"));
  });

  it.each(files.filter((f) => f !== CACHE_TAGS).map((f) => [path.relative(path.resolve(ROOT, "../.."), f), f]))("%s", (_name, file) => {
    const code = readFileSync(file, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
    expect(code, "use clearCacheTag / updateGarageTags from server/cache-tags").not.toMatch(/\bupdateTag\s*\(/);
  });
});
