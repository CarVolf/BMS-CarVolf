import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

const url = process.env.TEST_DATABASE_URL;

// The console guard and cache tags: the test decides who is signed in.
const h = vi.hoisted(() => ({ ctx: null as unknown, tags: [] as string[] }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  const guard = async (area?: string, opts: { superAdmin?: boolean } = {}) => {
    const ctx = h.ctx as { platform: { role: string; areas: string[] } } | null;
    if (!ctx?.platform) throw new ForbiddenError();
    if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
    if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
    return ctx;
  };
  return { ForbiddenError, assertPlatform: guard, requirePlatform: guard };
});
vi.mock("next/cache", () => ({
  updateTag: (tag: string) => h.tags.push(tag),
  revalidateTag: (tag: string) => h.tags.push(tag),
  cacheTag: () => {},
  cacheLife: () => {},
}));

describe.skipIf(!url)("vehicle option lists (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36);
  const userId = `vo-test-${stamp}`;
  const T = (s: string) => `ZZ ${s} ${stamp}`;
  const optionName = `Zz Fuel ${stamp}`;

  let vehicles: typeof import("@bms-carvolf/core/features/platform/masters/vehicle-actions");
  let options: typeof import("@bms-carvolf/core/features/platform/masters/vehicle-option-actions");

  const signIn = (role: "admin" | "super_admin") => {
    h.ctx = { user: { id: userId, name: "Test Console Admin", email: `${userId}@example.test` }, platform: { role, areas: ["vehicle_master"] }, garage: null, staff: null };
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Test Console Admin", email: `${userId}@example.test` });
    vehicles = await import("@bms-carvolf/core/features/platform/masters/vehicle-actions");
    options = await import("@bms-carvolf/core/features/platform/masters/vehicle-option-actions");
  });

  afterAll(async () => {
    const makes = await db.select({ id: schema.vehicleMake.id }).from(schema.vehicleMake).where(like(schema.vehicleMake.name, `ZZ % ${stamp}`));
    if (makes.length) {
      const ids = makes.map((m) => m.id);
      const models = await db.select({ id: schema.vehicleModel.id }).from(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, ids));
      if (models.length) await db.delete(schema.vehicleVariant).where(inArray(schema.vehicleVariant.modelId, models.map((m) => m.id)));
      await db.delete(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, ids));
      await db.delete(schema.vehicleMake).where(inArray(schema.vehicleMake.id, ids));
    }
    await db.delete(schema.fuelMaster).where(like(schema.fuelMaster.code, `zz_fuel_${stamp}%`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, userId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("lets only a Super Admin add options, codes them from the name and keeps the code on rename", async () => {
    signIn("admin");
    expect((await options.saveVehicleOption("fuel", null, { name: optionName, status: "active" })).ok).toBe(false);

    signIn("super_admin");
    const added = await options.saveVehicleOption("fuel", null, { name: optionName, status: "active" });
    expect(added.ok).toBe(true);
    const id = added.ok ? added.data.id : "";
    const [row] = await db.select().from(schema.fuelMaster).where(eq(schema.fuelMaster.id, id));
    expect(row?.code).toBe(`zz_fuel_${stamp}`);
    expect(h.tags).toContain("master:vehicles");

    const dup = await options.saveVehicleOption("fuel", null, { name: optionName.toUpperCase(), status: "active" });
    expect(dup.ok).toBe(false);

    expect((await options.saveVehicleOption("fuel", id, { name: `${optionName} Renamed`, status: "active" })).ok).toBe(true);
    const [renamed] = await db.select().from(schema.fuelMaster).where(eq(schema.fuelMaster.id, id));
    expect(renamed?.code).toBe(`zz_fuel_${stamp}`);
    expect(renamed?.name).toBe(`${optionName} Renamed`);
  });

  it("checks variant and make codes against the lists, and blocks deleting a code in use", async () => {
    signIn("super_admin");
    const code = `zz_fuel_${stamp}`;
    const [opt] = await db.select().from(schema.fuelMaster).where(eq(schema.fuelMaster.code, code));

    expect((await vehicles.saveMake(null, { name: T("Bad Segment"), segment: "no_such_segment", country: "", status: "active" })).ok).toBe(false);
    const make = await vehicles.saveMake(null, { name: T("Option Motors"), segment: "premium", country: "", status: "active" });
    const makeId = make.ok ? make.data.id : "";
    const model = await vehicles.saveModel(null, { makeId, name: "Option", bodyType: "", launchYear: "", status: "active" });
    const modelId = model.ok ? model.data.id : "";

    const unknown = await vehicles.saveVariant(null, { modelId, name: "X", fuel: "steam", transmission: "manual", engineCc: "", status: "active" });
    expect(unknown.ok).toBe(false);
    expect(!unknown.ok && unknown.fieldErrors?.fuel?.length).toBeTruthy();

    const v = await vehicles.saveVariant(null, { modelId, name: "X", fuel: code, transmission: "automatic", engineCc: "", status: "active" });
    expect(v.ok).toBe(true);
    const variantId = v.ok ? v.data.id : "";

    // Inactive: not for new rows, but a row that already has it can still be saved.
    expect((await options.saveVehicleOption("fuel", opt!.id, { name: opt!.name, status: "inactive" })).ok).toBe(true);
    expect((await vehicles.saveVariant(null, { modelId, name: "Y", fuel: code, transmission: "manual", engineCc: "", status: "active" })).ok).toBe(false);
    expect((await vehicles.saveVariant(variantId, { modelId, name: "X", fuel: code, transmission: "automatic", engineCc: "1500", status: "active" })).ok).toBe(true);

    const blocked = await options.deleteVehicleOption("fuel", opt!.id);
    expect(blocked.ok).toBe(false);

    await db.delete(schema.vehicleVariant).where(eq(schema.vehicleVariant.id, variantId));
    expect((await options.deleteVehicleOption("fuel", opt!.id)).ok).toBe(true);
  });
});
