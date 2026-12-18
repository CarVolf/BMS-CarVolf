import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

const url = process.env.TEST_DATABASE_URL;

// Console actions call assertPlatform; the test decides who is signed in (same rules as the DAL).
const auth = vi.hoisted(() => ({ ctx: null as null | { user: { id: string; name: string; email: string }; platform: { role: "super_admin" | "admin"; areas: string[] } | null } }));
vi.mock("@/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  return {
    ForbiddenError,
    assertPlatform: async (area?: string, opts: { superAdmin?: boolean } = {}) => {
      const ctx = auth.ctx;
      if (!ctx?.platform) throw new ForbiddenError();
      if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
      if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
      return ctx;
    },
  };
});

/*
 * Garage Features → Inventory → Track Inventory, the only place it is changed (Super Admin only).
 * The open-job-card re-sync is covered in apps/garage/tests/integration/stock-untracked.test.ts.
 */
describe.skipIf(!url)("Track Inventory from Garage Features (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const superId = `stk-super-${stamp}`;
  const adminId = `stk-admin-${stamp}`;
  let garageId = "";

  let features: typeof import("@/features/platform/features/actions");
  let featureQueries: typeof import("@/features/platform/features/queries");

  const asSuper = () => (auth.ctx = { user: { id: superId, name: "Neha CarVolf", email: `${superId}@example.test` }, platform: { role: "super_admin", areas: ["features", "garages"] } });
  const asAdminWithFeatures = () => (auth.ctx = { user: { id: adminId, name: "Arjun CarVolf", email: `${adminId}@example.test` }, platform: { role: "admin", areas: ["features", "garages"] } });
  const asAdminWithoutFeatures = () => (auth.ctx = { user: { id: adminId, name: "Arjun CarVolf", email: `${adminId}@example.test` }, platform: { role: "admin", areas: ["garages"] } });
  const setting = async () =>
    (await db.select({ value: schema.garageSetting.value }).from(schema.garageSetting).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "inventory"))))[0]?.value;

  beforeAll(async () => {
    features = await import("@/features/platform/features/actions");
    featureQueries = await import("@/features/platform/features/queries");
    await db.insert(schema.user).values([
      { id: superId, name: "Neha CarVolf", email: `${superId}@example.test` },
      { id: adminId, name: "Arjun CarVolf", email: `${adminId}@example.test` },
    ]);
    const [g] = await db.insert(schema.garage).values({ code: `STK${stamp}`, name: "Deshmukh Motors", status: "active" }).returning();
    garageId = g!.id;
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(inArray(schema.user.id, [superId, adminId]));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("starts off and turns on and off for one garage, with a reason in its activity log", async () => {
    expect((await featureQueries.garageFeatures(garageId))?.trackQuantity).toBe(false);

    asSuper();
    expect(await features.setStockTrackingAction({ garageId, trackQuantity: true, reason: "" })).toMatchObject({ ok: false, fieldErrors: { reason: [expect.any(String)] } });
    expect(await setting()).toBeUndefined();

    expect(await features.setStockTrackingAction({ garageId, trackQuantity: true, reason: "Owner wants stock counted" })).toMatchObject({ ok: true, data: { cards: 0 } });
    expect(await setting()).toEqual({ trackQuantity: true });
    expect((await featureQueries.garageFeatures(garageId))?.trackQuantity).toBe(true);

    const again = await features.setStockTrackingAction({ garageId, trackQuantity: true, reason: "Owner wants stock counted" });
    expect(again).toMatchObject({ ok: true, message: "Nothing to change: it's already that way." });

    expect(await features.setStockTrackingAction({ garageId, trackQuantity: false, reason: "Back to marking by hand" })).toMatchObject({ ok: true });
    expect(await setting()).toEqual({ trackQuantity: false });

    const log = await db
      .select({ summary: schema.activityLog.summary })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_setting")));
    expect(log.map((l) => l.summary).sort()).toEqual([
      "CarVolf turned off stock quantity tracking for Deshmukh Motors: Back to marking by hand",
      "CarVolf turned on stock quantity tracking for Deshmukh Motors: Owner wants stock counted",
    ]);
  });

  it("refuses anyone but a Super Admin, and garages that don't exist", async () => {
    asAdminWithoutFeatures();
    expect(await features.setStockTrackingAction({ garageId, trackQuantity: true, reason: "Trying it" })).toMatchObject({ ok: false });
    expect(await setting()).toEqual({ trackQuantity: false });

    asAdminWithFeatures();
    expect(await features.setStockTrackingAction({ garageId, trackQuantity: true, reason: "Trying it" })).toMatchObject({ ok: false, message: "Only a Super Admin can do that." });
    expect(await setting()).toEqual({ trackQuantity: false });

    asSuper();
    const missing = await features.setStockTrackingAction({ garageId: "00000000-0000-4000-8000-000000000000", trackQuantity: true, reason: "Trying it" });
    expect(missing).toMatchObject({ ok: false, message: "This garage no longer exists." });
  });
});
