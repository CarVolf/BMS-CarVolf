import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_ROOT, relPath, sourceFiles } from "./files";

/*
 * Cached garage reference data (src/server/reference-cache.ts) must be cleared by every write.
 * A file that writes one of the cached tables must call updateGarageTags (server actions) or
 * expireGarageTags (route handlers, crons), or be allow-listed below with the reason.
 * The backup restore (src/server/backup) clears the whole garage itself and is checked by its own tests.
 */

/** Drizzle identifier → SQL table name, for every table a cached reader reads. */
const CACHED_TABLES: Record<string, string> = {
  taxRate: "tax_rate",
  garageSetting: "garage_setting",
  garageService: "garage_service",
  bay: "bay",
  role: "role",
  garagePartCategory: "garage_part_category",
  garagePartBrand: "garage_part_brand",
};

const NOT_INVALIDATED: Record<string, string> = {
  "packages/core/src/features/settings/settings-store.ts": "writeSetting is a helper that runs inside the caller's transaction; its callers clear the tag after commit",
  "packages/core/src/features/settings/numbering-actions.ts": "writes the numbering setting, which is not cached (allocateNumber and Settings read it fresh)",
  "packages/core/src/features/settings/stock-tracking.ts": "writes the inventory setting, which is not cached: the console changes it too and can't clear this app's cache",
  "packages/core/src/features/attendance/actions.ts": "writes the attendance setting, which is not cached: the QR token must always be read fresh",
  "packages/core/src/features/platform/owner-emails/unsubscribe-actions.ts": "writes the marketing opt-out setting, which is not cached",
  "packages/core/src/features/platform/products/service.ts": "adds a product line's role inside the caller's transaction; the action clears the tag after commit",
  "packages/core/src/features/platform/provision.ts": "creates a new garage: nothing is cached for it yet",
  "packages/core/src/features/platform/masters/garage-sync.ts":
    "console-only bulk sync across every garage inside the caller's transaction; garage_service entries expire on CONSOLE_CACHE_LIFE",
};

function writesCachedTable(src: string): string[] {
  const hits = new Set<string>();
  for (const [ident, table] of Object.entries(CACHED_TABLES)) {
    if (new RegExp(`\\.(insert|update|delete)\\(\\s*${ident}\\s*\\)`).test(src)) hits.add(ident);
    if (new RegExp(`(insert\\s+into|update|delete\\s+from)\\s+"?${table}"?\\s`, "i").test(src.replace(/^\s*(\/\/|\*).*$/gm, ""))) hits.add(ident);
  }
  if (/\bwriteSetting\(/.test(src)) hits.add("garageSetting");
  return [...hits];
}

describe("cache invalidation guardrail", () => {
  const files = sourceFiles()
    .map((f) => ({ file: relPath(f), src: readFileSync(f, "utf8") }))
    .filter(({ file }) => !file.startsWith("packages/core/src/server/backup/") && file !== "packages/core/src/server/reference-cache.ts" && file !== "packages/core/src/server/cache-tags.ts");
  const writers = files.map((f) => ({ ...f, tables: writesCachedTable(f.src) })).filter((f) => f.tables.length > 0);

  it("finds the writers", () => {
    const names = writers.map((w) => w.file);
    expect(names).toContain("packages/core/src/features/settings/actions.ts");
    expect(names).toContain("packages/core/src/features/branches/actions.ts");
    expect(names).toContain("packages/core/src/features/staff/role-actions.ts");
  });

  it("every file that writes a cached table clears its cache tag", () => {
    const gaps = writers.filter((w) => !/\b(updateGarageTags|expireGarageTags)\(/.test(w.src) && !NOT_INVALIDATED[w.file]);
    const report = gaps.map((g) => `${g.file} writes ${g.tables.join(", ")}`).join("\n");
    expect(gaps, `Writes to cached tables without a cache tag cleared. Call updateGarageTags/expireGarageTags after commit, or allow-list with a reason:\n${report}`).toEqual([]);
  });

  it("the allow-list has no stale entries", () => {
    const known = new Set(writers.map((w) => w.file));
    expect(Object.keys(NOT_INVALIDATED).filter((k) => !known.has(k))).toEqual([]);
  });

  it("route handlers never call updateTag (it only works in server actions)", () => {
    const routes = files.filter((f) => /\/route\.ts$/.test(f.file) && /\bupdateGarageTags\(|\bupdateTag\(/.test(f.src));
    expect(routes.map((r) => r.file)).toEqual([]);
  });

  it("every cached reader is keyed and tagged by the garage", () => {
    const src = readFileSync(path.join(CORE_ROOT, "src/server/reference-cache.ts"), "utf8");
    const readers = [...src.matchAll(/export async function (\w+)\(([^)]*)\)[^{]*\{([\s\S]*?)\n\}/g)];
    expect(readers.length).toBeGreaterThanOrEqual(5);
    for (const [, name, params, body] of readers) {
      expect(params, `${name}: the garage id must be the first argument`).toMatch(/^garageId: string/);
      expect(params, `${name}: primitives only, never a context or transaction`).not.toMatch(/ctx|tx|Context/);
      expect(body, `${name}: needs "use cache"`).toMatch(/"use cache";/);
      expect(body, `${name}: needs garage tags`).toMatch(/cacheTag\(\.\.\.garageCacheTags\(garageId, "[a-z-]+"\)\)/);
    }
  });
});
