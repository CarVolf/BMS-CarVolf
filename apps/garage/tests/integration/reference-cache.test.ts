import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Cached garage reference data (src/server/reference-cache.ts).
 *
 * 1. Isolation: every reader returns only the garage it was asked for, and a branch id from
 *    another garage returns nothing.
 * 2. Query counts: the page loaders that use the readers, measured with every reader missing
 *    (what each render did before) and with every reader hitting. Vitest doesn't run Next's
 *    "use cache", so a hit is simulated with an in-memory memo keyed by the same arguments.
 *    The numbers are logged for docs/architecture/garage-backup-and-caching.md → Measuring.
 */

const url = process.env.TEST_DATABASE_URL;

const state = vi.hoisted(() => ({ ctx: null as unknown, memo: false, queries: 0 }));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({ requireModule: async () => state.ctx, assertCan: async () => state.ctx }));
vi.mock("@bms-carvolf/core/server/reference-cache", async (importOriginal) => {
  const real = await importOriginal<Record<string, (...args: unknown[]) => Promise<unknown>>>();
  const store = new Map<string, unknown>();
  const wrapped: Record<string, unknown> = { __clear: () => store.clear() };
  for (const [name, fn] of Object.entries(real)) {
    wrapped[name] = async (...args: unknown[]) => {
      if (!state.memo) return fn(...args);
      const key = `${name}:${JSON.stringify(args)}`;
      if (!store.has(key)) store.set(key, await fn(...args));
      return store.get(key);
    };
  }
  return wrapped;
});

describe.skipIf(!url)("reference data cache (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const ids = { a: "", b: "", aMain: "", bMain: "" };

  beforeAll(async () => {
    // The app's own db (src/server/db) reuses globalThis.pool outside production: count its queries.
    const appPool = new Pool({ connectionString: url, max: 3 });
    const query = appPool.query.bind(appPool) as (...a: unknown[]) => unknown;
    (appPool as unknown as { query: (...a: unknown[]) => unknown }).query = (...a: unknown[]) => {
      state.queries++;
      return query(...a);
    };
    (globalThis as unknown as { pool?: Pool }).pool = appPool;

    const [a, b] = await db
      .insert(schema.garage)
      .values([
        { code: `CA${stamp}`, name: "Cache A Garage", status: "active" },
        { code: `CB${stamp}`, name: "Cache B Garage", status: "active" },
      ])
      .returning();
    ids.a = a!.id;
    ids.b = b!.id;
    const [aMain, bMain] = await db
      .insert(schema.branch)
      .values([
        { garageId: ids.a, code: "MAIN", name: "A Main", isPrimary: true },
        { garageId: ids.b, code: "MAIN", name: "B Main", isPrimary: true },
      ])
      .returning();
    ids.aMain = aMain!.id;
    ids.bMain = bMain!.id;
    await db.insert(schema.role).values([
      { garageId: ids.a, key: "garage_admin", name: "Garage Admin", isSystem: true, permissions: {} },
      { garageId: ids.b, key: "garage_admin", name: "B Admin", isSystem: true, permissions: {} },
    ]);
    await db.insert(schema.taxRate).values([
      { garageId: ids.a, category: "Parts", rate: 1800, isDefault: true },
      { garageId: ids.b, category: "Labour", rate: 1800, isDefault: true },
    ]);
    await db.insert(schema.bay).values([
      { garageId: ids.a, branchId: ids.aMain, name: "Lift 1" },
      { garageId: ids.b, branchId: ids.bMain, name: "B Lift" },
    ]);
    await db.insert(schema.garageService).values([
      { garageId: ids.a, name: "General Service", price: 150000, minutes: 90 },
      { garageId: ids.b, name: "B Wash", price: 30000, minutes: 30 },
    ]);
    await db.insert(schema.garageSetting).values({ garageId: ids.a, key: "documents", value: { estimateValidityDays: 9 } });
  });

  afterAll(async () => {
    await db.delete(schema.garage).where(inArray(schema.garage.id, [ids.a, ids.b]));
    await pool.end();
    await (globalThis as unknown as { pool?: Pool }).pool?.end();
  });

  it("returns only the garage it was asked for", async () => {
    const c = await import("@bms-carvolf/core/server/reference-cache");
    expect((await c.cachedTaxRates(ids.a)).map((r) => r.category)).toEqual(["Parts"]);
    expect((await c.cachedRoles(ids.b)).map((r) => r.name)).toEqual(["B Admin"]);
    expect((await c.cachedBays(ids.a, ids.aMain)).map((r) => r.name)).toEqual(["Lift 1"]);
    expect((await c.cachedServiceCatalogue(ids.a, ids.aMain)).map((r) => r.name)).toEqual(["General Service"]);
    expect(await c.cachedSettingValue(ids.a, "documents")).toEqual({ estimateValidityDays: 9 });
    expect(await c.cachedSettingValue(ids.b, "documents")).toBeNull();
    // Another garage's branch id never leaks its rows.
    expect(await c.cachedBays(ids.a, ids.bMain)).toEqual([]);
    expect(await c.cachedServiceCatalogue(ids.a, ids.bMain)).toEqual([{ ...(await c.cachedServiceCatalogue(ids.a, ids.aMain))[0] }]);
  });

  it("measures queries per page render, readers missing vs hitting", async () => {
    state.ctx = {
      user: { id: "cache-user", name: "Owner", email: "owner@example.test" },
      garage: { id: ids.a, name: "Cache A Garage", code: `CA${stamp}`, status: "active" },
      staff: { id: "cache-staff", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
      branch: { id: ids.aMain, name: "A Main", code: "MAIN" },
      branches: [{ id: ids.aMain, name: "A Main", code: "MAIN", isPrimary: true, products: ["garage", "inventory"] }],
      products: ["garage", "inventory"],
      access: { modules: [], permissions: {} },
      support: false,
    };
    const cache = (await import("@bms-carvolf/core/server/reference-cache")) as unknown as { __clear: () => void };
    const { getSettingsData } = await import("@bms-carvolf/core/features/settings/queries");
    const { jobSheetEditOptions } = await import("@bms-carvolf/core/features/job-sheets/queries");
    const { staffFormOptions } = await import("@bms-carvolf/core/features/staff/queries");
    const { getBranch } = await import("@bms-carvolf/core/features/branches/queries");
    const { lineCatalogue } = await import("@bms-carvolf/core/features/estimates/queries");
    const pages: [string, () => Promise<unknown>][] = [
      ["Settings", () => getSettingsData()],
      ["Job card edit options", () => jobSheetEditOptions(ids.aMain)],
      ["Staff add/edit sheet", () => staffFormOptions()],
      ["Branch detail", () => getBranch(ids.aMain)],
      ["Estimate line catalogue", () => lineCatalogue(ids.a, ids.aMain)],
    ];
    const RUNS = 20;
    const rows: { page: string; missQueries: number; hitQueries: number; missMs: number; hitMs: number }[] = [];
    for (const [page, load] of pages) {
      const measure = async (memo: boolean) => {
        state.memo = memo;
        cache.__clear();
        await load(); // warm the connection, and the memo when hitting
        let queries = 0;
        const t0 = performance.now();
        for (let i = 0; i < RUNS; i++) {
          if (!memo) cache.__clear();
          state.queries = 0;
          await load();
          queries = state.queries;
        }
        return { queries, ms: (performance.now() - t0) / RUNS };
      };
      const miss = await measure(false);
      const hit = await measure(true);
      rows.push({ page, missQueries: miss.queries, hitQueries: hit.queries, missMs: +miss.ms.toFixed(2), hitMs: +hit.ms.toFixed(2) });
      expect(hit.queries).toBeLessThan(miss.queries);
    }
    state.memo = false;
    console.info("[reference-cache] queries and mean ms per render (PGlite, local)\n" + JSON.stringify(rows, null, 2));
  });
});
