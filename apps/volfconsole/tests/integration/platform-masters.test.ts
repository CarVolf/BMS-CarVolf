import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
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

const ALL_MASTERS = ["vehicle_master", "service_master", "locations", "parts_master"];

describe.skipIf(!url)("platform masters (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36);
  const userId = `pm-test-${stamp}`;
  const T = (s: string) => `ZZ ${s} ${stamp}`; // test-owned names, easy to clean up
  const created = { garages: [] as string[], plans: [] as string[] };

  let vehicles: typeof import("@bms-carvolf/core/features/platform/masters/vehicle-actions");
  let locations: typeof import("@bms-carvolf/core/features/platform/masters/location-actions");
  let parts: typeof import("@bms-carvolf/core/features/platform/masters/parts-actions");

  const signIn = (areas = ALL_MASTERS, role: "admin" | "super_admin" = "admin") => {
    h.ctx = { user: { id: userId, name: "Test Console Admin", email: `${userId}@example.test` }, platform: { role, areas }, garage: null, staff: null };
  };

  async function newGarage(label: string) {
    const [g] = await db.insert(schema.garage).values({ code: `PM${stamp.toUpperCase()}${created.garages.length}`, name: T(label) }).returning({ id: schema.garage.id });
    created.garages.push(g!.id);
    return g!.id;
  }

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Test Console Admin", email: `${userId}@example.test` });
    vehicles = await import("@bms-carvolf/core/features/platform/masters/vehicle-actions");
    locations = await import("@bms-carvolf/core/features/platform/masters/location-actions");
    parts = await import("@bms-carvolf/core/features/platform/masters/parts-actions");
  });

  afterAll(async () => {
    if (created.garages.length) await db.delete(schema.garage).where(inArray(schema.garage.id, created.garages));
    if (created.plans.length) await db.delete(schema.plan).where(inArray(schema.plan.id, created.plans));
    const makes = await db.select({ id: schema.vehicleMake.id }).from(schema.vehicleMake).where(like(schema.vehicleMake.name, `ZZ % ${stamp}`));
    if (makes.length) {
      const models = await db.select({ id: schema.vehicleModel.id }).from(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, makes.map((m) => m.id)));
      if (models.length) await db.delete(schema.vehicleVariant).where(inArray(schema.vehicleVariant.modelId, models.map((m) => m.id)));
      await db.delete(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, makes.map((m) => m.id)));
      await db.delete(schema.vehicleMake).where(inArray(schema.vehicleMake.id, makes.map((m) => m.id)));
    }
    const states = await db.select({ id: schema.state.id }).from(schema.state).where(like(schema.state.name, `ZZ % ${stamp}`));
    if (states.length) {
      await db.delete(schema.city).where(inArray(schema.city.stateId, states.map((s) => s.id)));
      await db.delete(schema.state).where(inArray(schema.state.id, states.map((s) => s.id)));
    }
    await db.delete(schema.partBrandMaster).where(like(schema.partBrandMaster.name, `ZZ % ${stamp}`));
    await db.delete(schema.partCategoryMaster).where(like(schema.partCategoryMaster.name, `ZZ % ${stamp}`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, userId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("refuses callers without the area", async () => {
    signIn(["garages"]);
    const r = await vehicles.saveMake(null, { name: T("Refused"), segment: "mass_market", country: "", status: "active" });
    expect(r).toEqual({ ok: false, message: "You don't have permission to do that." });
    h.ctx = null;
    expect((await parts.savePartBrand(null, { name: T("Nobody"), isOem: false })).ok).toBe(false);
    const [row] = await db.select().from(schema.vehicleMake).where(eq(schema.vehicleMake.name, T("Refused")));
    expect(row).toBeUndefined();
  });

  it("creates makes, models and variants with case-insensitive uniqueness per parent, audits and expires the garage cache", async () => {
    signIn();
    h.tags = [];
    const make = await vehicles.saveMake(null, { name: T("Motors"), segment: "premium", country: "India", status: "active" });
    expect(make.ok).toBe(true);
    const makeId = make.ok ? make.data.id : "";
    expect(h.tags).toContain("master:vehicles");

    const dupMake = await vehicles.saveMake(null, { name: T("motors").replace("ZZ motors", "zz MOTORS"), segment: "premium", country: "", status: "active" });
    expect(dupMake.ok).toBe(false);
    if (!dupMake.ok) expect(dupMake.fieldErrors?.name?.[0]).toMatch(/already in the master/);

    const other = await vehicles.saveMake(null, { name: T("Other Motors"), segment: "ev", country: "", status: "active" });
    const otherId = other.ok ? other.data.id : "";

    const model = await vehicles.saveModel(null, { makeId, name: "Swift", bodyType: "hatchback", launchYear: "2024", status: "active" });
    expect(model.ok).toBe(true);
    const modelId = model.ok ? model.data.id : "";
    const dupModel = await vehicles.saveModel(null, { makeId, name: "SWIFT", bodyType: "", launchYear: "", status: "active" });
    expect(dupModel.ok).toBe(false);
    // Same name under a different manufacturer is fine.
    expect((await vehicles.saveModel(null, { makeId: otherId, name: "Swift", bodyType: "", launchYear: "", status: "upcoming" })).ok).toBe(true);

    const v1 = await vehicles.saveVariant(null, { modelId, name: "VXi", fuel: "petrol", transmission: "manual", engineCc: "1197", status: "active" });
    expect(v1.ok).toBe(true);
    expect((await vehicles.saveVariant(null, { modelId, name: "vxi", fuel: "petrol", transmission: "manual", engineCc: "", status: "active" })).ok).toBe(false);
    // Same trim name with another fuel is a different variant.
    expect((await vehicles.saveVariant(null, { modelId, name: "VXi", fuel: "cng", transmission: "manual", engineCc: "", status: "active" })).ok).toBe(true);

    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.actorId, userId), eq(schema.activityLog.entityId, makeId)));
    expect(logs.map((l) => l.action)).toContain("create");
    expect(logs[0]!.garageId).toBeNull();

    // Edits are audited with only the changed fields.
    expect((await vehicles.saveMake(makeId, { name: T("Motors"), segment: "luxury", country: "India", status: "active" })).ok).toBe(true);
    const [upd] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, makeId), eq(schema.activityLog.action, "update")));
    expect(upd!.before).toEqual({ segment: "premium" });
    expect(upd!.after).toEqual({ segment: "luxury" });
  });

  it("refuses to delete masters in use and deletes unused ones", async () => {
    signIn();
    const [make] = await db.select().from(schema.vehicleMake).where(eq(schema.vehicleMake.name, T("Motors")));
    const [model] = await db.select().from(schema.vehicleModel).where(and(eq(schema.vehicleModel.makeId, make!.id), eq(schema.vehicleModel.name, "Swift")));
    const [variant] = await db
      .select()
      .from(schema.vehicleVariant)
      .where(and(eq(schema.vehicleVariant.modelId, model!.id), eq(schema.vehicleVariant.fuel, "petrol")));

    // A garage vehicle linked to a variant keeps the variant, its model and its make alive.
    const garageId = await newGarage("Masters Garage");
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    await db.insert(schema.vehicle).values({ garageId, customerId: c!.id, variantId: variant!.id, make: "Test", model: "Swift", registrationNo: "RJ-14-CB-7781", registrationKey: `RJ14CB${stamp}`, qrToken: `qr-pm-${stamp}` });
    const blockedMake = await vehicles.deleteMake(make!.id);
    expect(blockedMake).toMatchObject({ ok: false, message: expect.stringMatching(/1 vehicle across garages use its models\. Set it to Inactive/) });
    const blockedModel = await vehicles.deleteModel(model!.id);
    expect(blockedModel).toMatchObject({ ok: false, message: expect.stringMatching(/1 vehicle across garages use its variants/) });
    const blockedVariant = await vehicles.deleteVariant(variant!.id);
    expect(blockedVariant.ok).toBe(false);
    if (!blockedVariant.ok) expect(blockedVariant.message).toMatch(/1 vehicle across garages/);

    // Deactivating is always allowed.
    expect((await vehicles.saveVariant(variant!.id, { modelId: model!.id, name: "VXi", fuel: "petrol", transmission: "manual", engineCc: "1197", status: "inactive" })).ok).toBe(true);

    const [cng] = await db.select().from(schema.vehicleVariant).where(and(eq(schema.vehicleVariant.modelId, model!.id), eq(schema.vehicleVariant.fuel, "cng")));
    expect((await vehicles.deleteVariant(cng!.id)).ok).toBe(true);
    const deleted = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, cng!.id), eq(schema.activityLog.action, "delete")));
    expect(deleted).toHaveLength(1);

    // Nothing in a garage uses this make: it goes with its models and variants, in one audited delete.
    const [spare] = await db.insert(schema.vehicleMake).values({ name: T("Spare Motors"), segment: "mass_market" }).returning();
    const [m1] = await db.insert(schema.vehicleModel).values({ makeId: spare!.id, name: "Alto" }).returning();
    await db.insert(schema.vehicleModel).values({ makeId: spare!.id, name: "Celerio" });
    await db.insert(schema.vehicleVariant).values([{ modelId: m1!.id, name: "LXi", fuel: "petrol", transmission: "manual" }, { modelId: m1!.id, name: "VXi", fuel: "petrol", transmission: "manual" }]);
    const gone = await vehicles.deleteMake(spare!.id);
    expect(gone).toMatchObject({ ok: true, message: `Deleted ${T("Spare Motors")} with 2 models and 2 variants.` });
    expect(await db.select().from(schema.vehicleModel).where(eq(schema.vehicleModel.makeId, spare!.id))).toHaveLength(0);
    expect(await db.select().from(schema.vehicleVariant).where(eq(schema.vehicleVariant.modelId, m1!.id))).toHaveLength(0);
    const [audit] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, spare!.id), eq(schema.activityLog.action, "delete")));
    expect(audit!.summary).toBe(`Deleted manufacturer ${T("Spare Motors")} with 2 models and 2 variants`);
  });

  it("validates states and cities, keeps them unique and protects ones in use", async () => {
    signIn();
    h.tags = [];
    const s = await locations.saveState(null, { name: T("Pradesh"), code: "qz", gstCode: "98", isUnionTerritory: false });
    expect(s.ok).toBe(true);
    expect(h.tags).toContain("master:locations");
    const stateId = s.ok ? s.data.id : "";
    const [row] = await db.select().from(schema.state).where(eq(schema.state.id, stateId));
    expect(row!.code).toBe("QZ");

    const bad = await locations.saveState(null, { name: T("Bad"), code: "Q1", gstCode: "8", isUnionTerritory: false });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors ?? {}).sort()).toEqual(["code", "gstCode"]);
    const clash = await locations.saveState(null, { name: T("pradesh").replace("ZZ pradesh", "zz PRADESH"), code: "QZ", gstCode: "98", isUnionTerritory: true });
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(Object.keys(clash.fieldErrors ?? {}).sort()).toEqual(["code", "gstCode", "name"]);

    const city = await locations.saveCity(null, { stateId, name: "Testpur" });
    expect(city.ok).toBe(true);
    expect((await locations.saveCity(null, { stateId, name: "TESTPUR" })).ok).toBe(false);
    const cityId = city.ok ? city.data.id : "";

    // A customer in one of its cities keeps the city and the state.
    const garageId = await newGarage("Location Garage");
    await db.insert(schema.customer).values({ garageId, code: "CU-0002", name: "Neha Joshi", phone: "+919829000002", cityId });
    const usedCity = await locations.deleteCity(cityId);
    expect(usedCity.ok).toBe(false);
    if (!usedCity.ok) expect(usedCity.message).toMatch(/customers use it/);
    expect(await locations.deleteState(stateId)).toMatchObject({ ok: false, message: expect.stringMatching(/use it or its cities/) });

    // Once nothing uses them, the state goes with its cities.
    await db.delete(schema.customer).where(eq(schema.customer.garageId, garageId));
    expect((await locations.saveCity(null, { stateId, name: "Second Testpur" })).ok).toBe(true);
    expect(await locations.deleteState(stateId)).toMatchObject({ ok: true, message: `Deleted ${T("Pradesh")} with 2 cities.` });
    expect(await db.select().from(schema.city).where(eq(schema.city.stateId, stateId))).toHaveLength(0);
  });

  it("Facility Master: Super Admin only; renames and deletes carry into branches", async () => {
    const fac = await import("@bms-carvolf/core/features/platform/masters/facility-actions");
    const garageId = await newGarage("Facility Garage");
    const name = T("Valet Desk");

    signIn();
    expect((await fac.saveFacility(null, { name })).ok).toBe(false); // an Admin can't

    signIn(ALL_MASTERS, "super_admin");
    const made = await fac.saveFacility(null, { name });
    if (!made.ok) throw new Error(made.message);
    expect((await fac.saveFacility(null, { name: name.toUpperCase() })).ok).toBe(false); // duplicate, any case

    const [br] = await db.insert(schema.branch).values({ garageId, code: "FAC", name: "Main", details: { facilities: ["Car Wash", name] } }).returning();
    const facilitiesOf = async () => ((await db.select({ d: schema.branch.details }).from(schema.branch).where(eq(schema.branch.id, br!.id)))[0]!.d as { facilities: string[] }).facilities;

    const renamed = T("Valet Parking");
    expect((await fac.saveFacility(made.data.id, { name: renamed })).ok).toBe(true);
    expect(await facilitiesOf()).toEqual(["Car Wash", renamed]);

    expect((await fac.deleteFacility(made.data.id)).ok).toBe(true);
    expect(await facilitiesOf()).toEqual(["Car Wash"]);
  });

  it("lets a Super Admin delete in-use masters; garage records keep their copy, invoices keep their state", async () => {
    signIn();
    const garageId = await newGarage("Override Garage");
    const [make] = await db.insert(schema.vehicleMake).values({ name: T("Override Motors"), segment: "mass_market" }).returning();
    const [model] = await db.insert(schema.vehicleModel).values({ makeId: make!.id, name: "Dzire" }).returning();
    const [variant] = await db.insert(schema.vehicleVariant).values({ modelId: model!.id, name: "ZXi", fuel: "petrol", transmission: "manual" }).returning();
    const [cust] = await db.insert(schema.customer).values({ garageId, code: "CU-0009", name: "Arjun Mehta", phone: "+919829000009" }).returning();
    const [veh] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: cust!.id, variantId: variant!.id, make: "Override Motors", model: "Dzire", registrationNo: "RJ-14-OV-1001", registrationKey: `RJ14OV${stamp}`, qrToken: `qr-ov-${stamp}` })
      .returning();

    // An Admin can't override; the in-use reason stands.
    expect(await vehicles.deleteMake(make!.id, true)).toMatchObject({ ok: false, message: expect.stringMatching(/Super Admin/) });
    expect(await vehicles.deleteMake(make!.id)).toMatchObject({ ok: false, message: expect.stringMatching(/1 vehicle across garages/) });

    // A Super Admin can: the vehicle keeps its make and model text and loses the variant link.
    signIn(ALL_MASTERS, "super_admin");
    expect(await vehicles.deleteMake(make!.id, true)).toMatchObject({ ok: true, message: expect.stringMatching(/with 1 model and 1 variant\. Garage records keep their own copy/) });
    const [after] = await db.select().from(schema.vehicle).where(eq(schema.vehicle.id, veh!.id));
    expect(after).toMatchObject({ variantId: null, make: "Override Motors", model: "Dzire" });
    const [audit] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, make!.id), eq(schema.activityLog.action, "delete")));
    expect(audit!.summary).toMatch(/Super Admin override: 1 vehicle across garages use its models/);

    // A state on an issued invoice stays, even for a Super Admin.
    const st = await locations.saveState(null, { name: T("Taxland"), code: "TX", gstCode: "97", isUnionTerritory: false });
    const stateId = st.ok ? st.data.id : "";
    const [br] = await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", stateId }).returning();
    const [inv] = await db.insert(schema.invoice).values({ garageId, branchId: br!.id, customerId: cust!.id, customerName: "Arjun Mehta", placeOfSupplyStateId: stateId }).returning();
    expect(await locations.deleteState(stateId, true)).toMatchObject({ ok: false, message: expect.stringMatching(/tax records/) });
    await db.delete(schema.invoice).where(eq(schema.invoice.id, inv!.id));
    // Without invoices, the override goes through and the branch keeps its address without the state.
    expect(await locations.deleteState(stateId)).toMatchObject({ ok: false, message: expect.stringMatching(/branches or customers use it/) });
    expect((await locations.deleteState(stateId, true)).ok).toBe(true);
    const [b] = await db.select().from(schema.branch).where(eq(schema.branch.id, br!.id));
    expect(b!.stateId).toBeNull();
    signIn();
  });

  it("keeps part categories and brands unique and protects ones garages use", async () => {
    signIn();
    const cat = await parts.savePartCategory(null, { name: T("Brake System"), hsnCode: "8708", defaultTaxRate: "2800" });
    expect(cat.ok).toBe(true);
    expect((await parts.savePartCategory(null, { name: T("brake system").replace("ZZ brake", "zz BRAKE"), hsnCode: "", defaultTaxRate: "" })).ok).toBe(false);
    expect((await parts.savePartCategory(null, { name: T("Bad HSN"), hsnCode: "87", defaultTaxRate: "" })).ok).toBe(false);

    const brand = await parts.savePartBrand(null, { name: T("Bosch"), isOem: false });
    expect(brand.ok).toBe(true);
    const brandId = brand.ok ? brand.data.id : "";
    const garageId = await newGarage("Parts Garage");
    await db.insert(schema.part).values({ garageId, partNumber: `BP-${stamp}`, name: "Brake pads — front", brandId, sellingPrice: 1450_00 });
    const blocked = await parts.deletePartBrand(brandId);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toMatch(/1 part/);
    expect((await parts.deletePartCategory(cat.ok ? cat.data.id : "")).ok).toBe(true);
  });
  it("lists every master with counts, filters and sorting", async () => {
    signIn();
    const list = { page: 1, size: 10 } as const;
    const vq = await import("@bms-carvolf/core/features/platform/masters/vehicle-queries");
    const makes = await vq.listMakes({ ...list, q: `motors ${stamp}`, sort: { field: "vehicles", dir: "desc" } });
    expect(makes.rows[0]).toMatchObject({ name: T("Motors"), models: 1, variants: 1, vehicles: 1 });
    const models = await vq.listModels({ ...list, sort: { field: "variants", dir: "desc" } }, { makeId: makes.rows[0]!.id });
    expect(models.rows).toHaveLength(1);
    expect(models.rows[0]).toMatchObject({ name: "Swift", variants: 1, vehicles: 1, parts: 0 });
    const variants = await vq.listVariants({ ...list, sort: { field: "vehicles", dir: "desc" } }, { makeId: makes.rows[0]!.id, fuel: "petrol", status: "inactive" });
    expect(variants.rows[0]).toMatchObject({ name: "VXi", vehicles: 1 });
    expect((await vq.vehicleMasterStats()).makes).toBeGreaterThan(0);
    expect((await vq.vehicleMasterPickers()).models.some((m) => m.makeId === makes.rows[0]!.id)).toBe(true);

    const lq = await import("@bms-carvolf/core/features/platform/masters/location-queries");
    expect((await lq.listStates({ ...list, sort: { field: "cities", dir: "desc" } }, { kind: "state" })).total).toBeGreaterThanOrEqual(0);
    expect((await lq.listCities({ ...list, q: "a", sort: { field: "used", dir: "desc" } })).rows.length).toBeLessThanOrEqual(10);
    expect(await lq.locationStats()).toHaveProperty("cities");

    const pq = await import("@bms-carvolf/core/features/platform/masters/parts-queries");
    expect((await pq.listPartBrands({ ...list, q: `bosch ${stamp}`, sort: { field: "parts", dir: "desc" } }, { oem: "aftermarket" })).rows[0]).toMatchObject({ name: T("Bosch"), parts: 1 });
    expect((await pq.listPartCategories({ ...list, sort: { field: "rate", dir: "asc" } })).rows.length).toBeLessThanOrEqual(10);
    expect(await pq.partsMasterStats()).toHaveProperty("oem");
  });
});
