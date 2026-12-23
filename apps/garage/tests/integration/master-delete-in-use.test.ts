import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Deleting a state, city, part brand or part category in the console while something still points at
 * it: a plain refusal, whichever error code this Postgres gives (23503 or 23001). The real actions
 * and database run; the console guard is given.
 */
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const guard = async () => h.ctx;
  return { ForbiddenError, assertPlatform: guard, requirePlatform: guard };
});
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("deleting master rows that are in use (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `md-test-${stamp}`;
  let stateId = "";
  let cityStateId = "";
  let insurerId = "";

  let locations: typeof import("@bms-carvolf/core/features/platform/masters/location-actions");
  let parts: typeof import("@bms-carvolf/core/features/platform/masters/parts-actions");
  let deleteAll: typeof import("@bms-carvolf/core/features/platform/masters/delete-all-actions");

  const stateExists = async () => (await db.select().from(schema.state).where(eq(schema.state.id, stateId))).length === 1;

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Asha Rao", email: `${userId}@example.test` });
    h.ctx = { user: { id: userId, name: "Asha Rao", email: `${userId}@example.test` }, platform: { role: "super_admin", areas: [] }, garage: null, staff: null };
    stateId = (await db.insert(schema.state).values({ name: `ZZ In Use ${stamp}`, code: "ZW", gstCode: "94" }).returning())[0]!.id;
    cityStateId = (await db.insert(schema.state).values({ name: `ZZ In Use B ${stamp}`, code: "ZV", gstCode: "93" }).returning())[0]!.id;
    insurerId = (await db.insert(schema.insurer).values({ name: `Safe Insurance MD ${stamp}` }).returning())[0]!.id;
    await db.insert(schema.insurerOffice).values({ insurerId, stateId, gstin: "94AABCS1429B1ZX" });
    locations = await import("@bms-carvolf/core/features/platform/masters/location-actions");
    parts = await import("@bms-carvolf/core/features/platform/masters/parts-actions");
    deleteAll = await import("@bms-carvolf/core/features/platform/masters/delete-all-actions");
  });

  afterAll(async () => {
    if (insurerId) await db.delete(schema.insurer).where(eq(schema.insurer.id, insurerId));
    for (const id of [stateId, cityStateId].filter(Boolean)) {
      await db.delete(schema.city).where(eq(schema.city.stateId, id));
      await db.delete(schema.state).where(eq(schema.state.id, id));
    }
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, userId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("Delete All keeps every state while an insurer has an office in one", async () => {
    const before = (await db.select().from(schema.state)).length;
    expect(await deleteAll.deleteAllMaster("states", "DELETE ALL")).toEqual({ ok: false, message: "Some rows are still in use, so nothing was deleted." });
    expect((await db.select().from(schema.state)).length).toBe(before);
  });

  it("refuses a state an insurer has an office in, then deletes it once the office is gone", async () => {
    const refusal = { ok: false, message: "This state is still in use, so it can't be deleted." };
    expect(await locations.deleteState(stateId)).toEqual(refusal);
    // The Super Admin override is for garages' own records; it doesn't remove an insurer's office.
    expect(await locations.deleteState(stateId, true)).toEqual(refusal);
    expect(await stateExists()).toBe(true);
    await db.delete(schema.insurerOffice).where(eq(schema.insurerOffice.insurerId, insurerId));
    expect((await locations.deleteState(stateId)).ok).toBe(true);
    expect(await stateExists()).toBe(false);
  });

  it.each([
    ["city", "city", async () => (await db.insert(schema.city).values({ stateId: cityStateId, name: `Baner ${stamp}` }).returning())[0]!.id, (id: string) => locations.deleteCity(id)],
    ["part brand", "part_brand_master", async () => (await db.insert(schema.partBrandMaster).values({ name: `Bosch ${stamp}` }).returning())[0]!.id, (id: string) => parts.deletePartBrand(id)],
    ["part category", "part_category_master", async () => (await db.insert(schema.partCategoryMaster).values({ name: `Lamps ${stamp}` }).returning())[0]!.id, (id: string) => parts.deletePartCategory(id)],
  ] as const)("refuses a %s when something its own check doesn't know points at it", async (_name, table, add, remove) => {
    const id = await add();
    // Stands in for a record added between the check and the delete.
    const link = `master_link_${stamp}`;
    await db.execute(sql.raw(`create table "${link}" (row_id uuid references "${table}"(id) on delete restrict)`));
    try {
      await db.execute(sql.raw(`insert into "${link}" values ('${id}')`));
      const r = await remove(id);
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/^This .+ is still in use, so it can't be deleted\.$/);
    } finally {
      await db.execute(sql.raw(`drop table "${link}"`));
    }
    expect((await remove(id)).ok).toBe(true);
  });
});
