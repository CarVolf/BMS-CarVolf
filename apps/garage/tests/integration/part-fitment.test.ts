import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { lineCatalogue } from "@bms-carvolf/core/features/estimates/queries";
import { partFitIndex, vehicleFit, vehicleFits } from "@bms-carvolf/core/features/inventory/parts/fit-queries";
import { pickerParts } from "@bms-carvolf/core/features/job-sheets/fitment";
// Cached readers run uncached here; tags are cleared as no-ops.
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

/*
 * The part pickers' vehicle filter against the database: placing a car (variant, typed make and
 * model, make only), the parts each garage's catalogue offers for it, and the Inventory Master
 * fallback. Another garage's parts and vehicles never show.
 */
describe.skipIf(!url)("part fitment for the part pickers (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const makeName = `Fit Maruti ${stamp}`;
  const ids = {} as Record<string, string>;
  const garages: string[] = [];
  const makes: string[] = [];
  const masterItems: string[] = [];

  beforeAll(async () => {
    const [g1, g2] = await db
      .insert(schema.garage)
      .values([
        { code: `FT1${stamp}`, name: "Fitment Garage" },
        { code: `FT2${stamp}`, name: "Other Garage" },
      ])
      .returning();
    garages.push(g1!.id, g2!.id);
    ids.g1 = g1!.id;
    ids.g2 = g2!.id;
    const [b] = await db.insert(schema.branch).values({ garageId: ids.g1!, code: "T1", name: "Test Branch" }).returning();
    ids.branch = b!.id;

    const [maruti, hyundai] = await db
      .insert(schema.vehicleMake)
      .values([
        { name: makeName, segment: "mass_market" },
        { name: `Fit Hyundai ${stamp}`, segment: "mass_market" },
      ])
      .returning();
    makes.push(maruti!.id, hyundai!.id);
    ids.maruti = maruti!.id;
    const [swift, dzire, creta] = await db
      .insert(schema.vehicleModel)
      .values([
        { makeId: maruti!.id, name: "Swift" },
        { makeId: maruti!.id, name: "Dzire" },
        { makeId: hyundai!.id, name: "Creta" },
      ])
      .returning();
    ids.swift = swift!.id;
    ids.dzire = dzire!.id;
    ids.creta = creta!.id;
    const [variant] = await db.insert(schema.vehicleVariant).values({ modelId: ids.swift, name: "VXi", fuel: "petrol", transmission: "manual" }).returning();

    // Inventory Master items: one with no garage rows of its own, one whose garage copy has its own.
    const [mDzire, mCreta] = await db
      .insert(schema.inventoryMaster)
      .values([
        { partNumber: `FT-MD-${stamp}`, name: "Cabin filter" },
        { partNumber: `FT-MC-${stamp}`, name: "Wiper blade" },
      ])
      .returning();
    masterItems.push(mDzire!.id, mCreta!.id);
    await db.insert(schema.inventoryMasterFit).values([
      { itemId: mDzire!.id, vehicleModelId: ids.dzire },
      { itemId: mCreta!.id, vehicleModelId: ids.creta },
    ]);

    const parts = await db
      .insert(schema.part)
      .values([
        { garageId: ids.g1!, partNumber: "BP-SW-1", name: "Brake pads — front", sellingPrice: 1450_00 },
        { garageId: ids.g1!, partNumber: "FM-DZ-1", name: "Floor mats — Dzire", sellingPrice: 900_00 },
        { garageId: ids.g1!, partNumber: "AF-CR-1", name: "Air filter — Creta", sellingPrice: 650_00 },
        { garageId: ids.g1!, partNumber: "EO-5W30", name: "Engine Oil 5W-30", sellingPrice: 520_00, isUniversal: true },
        { garageId: ids.g1!, partNumber: "OLD-1", name: "Old stock bulb", sellingPrice: 80_00 },
        { garageId: ids.g1!, partNumber: "CF-1", name: "Cabin filter", sellingPrice: 400_00, inventoryMasterId: mDzire!.id },
        { garageId: ids.g1!, partNumber: "WB-1", name: "Wiper blade", sellingPrice: 300_00, inventoryMasterId: mCreta!.id },
        { garageId: ids.g2!, partNumber: "BP-SW-9", name: "Brake pads — other garage", sellingPrice: 1400_00 },
      ])
      .returning();
    [ids.pads, ids.mats, ids.filter, ids.oil, ids.untagged, ids.cabin, ids.wiper, ids.otherPads] = parts.map((p) => p.id);
    await db.insert(schema.partCompatibility).values([
      { partId: ids.pads!, vehicleModelId: ids.swift },
      { partId: ids.mats!, vehicleModelId: ids.dzire },
      { partId: ids.filter!, vehicleModelId: ids.creta },
      // The garage's own fit wins over the master's (Creta).
      { partId: ids.wiper!, vehicleModelId: ids.swift },
      { partId: ids.otherPads!, vehicleModelId: ids.swift },
    ]);

    const [c1, c2] = await db
      .insert(schema.customer)
      .values([
        { garageId: ids.g1!, code: "CU-0001", name: "Anil Deshmukh", phone: "+919822054321" },
        { garageId: ids.g2!, code: "CU-0001", name: "Priya Nair", phone: "+919822054322" },
      ])
      .returning();
    const car = (garageId: string, customerId: string, n: number, make: string, model: string, variantId?: string) => ({
      garageId,
      customerId,
      variantId,
      make,
      model,
      registrationNo: `MH-12-FT-${n}${stamp.slice(-3)}`,
      registrationKey: `MH12FT${n}${stamp.slice(-3)}`,
      qrToken: `qr-fit-${n}-${stamp}`,
    });
    const vehicles = await db
      .insert(schema.vehicle)
      .values([
        car(ids.g1!, c1!.id, 1, makeName, "Swift", variant!.id),
        car(ids.g1!, c1!.id, 2, `  ${makeName.toLowerCase()} `, "swift"),
        car(ids.g1!, c1!.id, 3, makeName, "Baleno"),
        car(ids.g1!, c1!.id, 4, "Tata", "Nexon"),
        car(ids.g2!, c2!.id, 5, makeName, "Swift", variant!.id),
      ])
      .returning();
    [ids.byVariant, ids.typed, ids.makeOnly, ids.unknown, ids.otherCar] = vehicles.map((v) => v.id);
  });

  afterAll(async () => {
    if (garages.length) await db.delete(schema.garage).where(inArray(schema.garage.id, garages));
    if (masterItems.length) await db.delete(schema.inventoryMaster).where(inArray(schema.inventoryMaster.id, masterItems));
    if (makes.length) {
      const models = await db.select({ id: schema.vehicleModel.id }).from(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, makes));
      await db.delete(schema.vehicleVariant).where(inArray(schema.vehicleVariant.modelId, models.map((m) => m.id)));
      await db.delete(schema.vehicleModel).where(inArray(schema.vehicleModel.makeId, makes));
      await db.delete(schema.vehicleMake).where(inArray(schema.vehicleMake.id, makes));
    }
    await pool.end();
  });

  it("places a car by its variant, by its make and model as typed, or by make alone", async () => {
    const cars = await vehicleFits(ids.g1!, [ids.byVariant!, ids.typed!, ids.makeOnly!, ids.unknown!]);
    expect(cars.get(ids.byVariant!)).toEqual({ modelId: ids.swift, makeId: ids.maruti });
    expect(cars.get(ids.typed!)).toEqual({ modelId: ids.swift, makeId: ids.maruti });
    expect(cars.get(ids.makeOnly!)).toEqual({ modelId: null, makeId: ids.maruti });
    expect(cars.get(ids.unknown!)).toEqual({ modelId: null, makeId: null });
  });

  it("never places another garage's vehicle", async () => {
    expect(await vehicleFit(ids.g1!, ids.otherCar)).toEqual({ modelId: null, makeId: null });
  });

  it("fits by model: the model's parts, universal parts, and the garage's own fit over the master's", async () => {
    const car = await vehicleFit(ids.g1!, ids.byVariant);
    const { parts } = await lineCatalogue(ids.g1!, ids.branch!);
    expect(pickerParts(parts, car).map((p) => p.partNumber).sort()).toEqual(["BP-SW-1", "EO-5W30", "WB-1"]);
  });

  it("fits by make: every model of the make, with the master's fits for an imported part that has none of its own", async () => {
    const car = await vehicleFit(ids.g1!, ids.makeOnly);
    const { parts } = await lineCatalogue(ids.g1!, ids.branch!);
    expect(pickerParts(parts, car).map((p) => p.partNumber).sort()).toEqual(["BP-SW-1", "CF-1", "EO-5W30", "FM-DZ-1", "WB-1"]);
  });

  it("offers only universal parts for a car the master can't place, every part with no vehicle, and labels what each part fits", async () => {
    const car = await vehicleFit(ids.g1!, ids.unknown);
    const { parts } = await lineCatalogue(ids.g1!, ids.branch!);
    expect(pickerParts(parts, car).map((p) => p.partNumber)).toEqual(["EO-5W30"]);
    expect(pickerParts(parts, await vehicleFit(ids.g1!, null))).toHaveLength(7);
    const byNumber = new Map(parts.map((p) => [p.partNumber, p]));
    expect(byNumber.get("BP-SW-1")?.fits).toBe(`${makeName} Swift`);
    expect(byNumber.get("CF-1")?.fits).toBe(`${makeName} Dzire`);
    expect(byNumber.get("EO-5W30")?.fits).toBe("Universal");
    expect(byNumber.get("OLD-1")?.fits).toBe("");
  });

  it("never shows another garage's parts", async () => {
    const { parts } = await lineCatalogue(ids.g1!, ids.branch!);
    expect(parts.map((p) => p.id)).not.toContain(ids.otherPads);
    const index = await partFitIndex(ids.g1!);
    expect(index.has(ids.otherPads!)).toBe(false);
    const other = await partFitIndex(ids.g2!);
    expect([...other.keys()]).toEqual([ids.otherPads]);
    const [stray] = await db.select().from(schema.part).where(eq(schema.part.id, ids.otherPads!));
    expect(stray?.garageId).toBe(ids.g2);
  });
});
