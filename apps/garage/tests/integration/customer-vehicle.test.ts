import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { CustomerVehicleInput } from "@bms-carvolf/core/features/customers/customer-vehicle-schema";

/* Add Customer & Vehicle: one save creates both, or adds a vehicle to an existing customer. */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown, rights: new Set<string>() }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      if (!auth.ctx || !auth.rights.has(`${module}.${right}`)) throw new ForbiddenError();
      return auth.ctx;
    },
    requireModule: async () => auth.ctx,
  };
});
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined }));

describe.skipIf(!url)("add customer & vehicle (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `cv-${stamp}`;
  let garageId = "";
  let stateId = "";
  let cityId = "";
  let otherCityId = "";
  const stateIds: string[] = [];

  const input = (over: Partial<CustomerVehicleInput["customer"]> = {}, veh: Partial<CustomerVehicleInput["vehicle"]> = {}): CustomerVehicleInput => ({
    existingCustomerId: "",
    customer: {
      type: "individual",
      name: "Karan Patil",
      companyName: "",
      gstin: "",
      phone: "98201 25533",
      whatsappSame: true,
      whatsapp: "",
      email: "",
      dateOfBirth: "1990-04-12",
      gender: "male",
      preferredChannel: "whatsapp",
      addressLine1: "14, Baner Road",
      stateId,
      cityId,
      pincode: "411045",
      ...over,
    },
    vehicle: { vin: "MALC381CLNM123456", registrationNo: "MH 12 AB 3456", make: "Hyundai", model: "Creta", variant: "SX", variantId: "", fuel: "petrol", engineNo: "", transmission: "manual", colour: "White", year: "2022", odometerKm: "42,500", ...veh },
  });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Front Desk", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `CV${stamp}`, name: "Customer Vehicle Test Garage" }).returning();
    garageId = g!.id;
    // Two throwaway states with codes no other suite uses (state code and GST code are unique).
    const used = await db.select({ code: schema.state.code, gst: schema.state.gstCode }).from(schema.state);
    const free = (all: string[], taken: string[]) => all.filter((x) => !taken.includes(x));
    const codes = free(["J1", "J2", "J3", "J4", "J5", "J6", "J7", "J9"], used.map((u) => u.code));
    const gsts = free(["91", "92", "93", "94", "95", "96"], used.map((u) => u.gst));
    const [st] = await db.insert(schema.state).values({ name: `Test State ${stamp}`, code: codes[0]!, gstCode: gsts[0]! }).returning();
    const [st2] = await db.insert(schema.state).values({ name: `Other State ${stamp}`, code: codes[1]!, gstCode: gsts[1]! }).returning();
    stateId = st!.id;
    stateIds.push(st!.id, st2!.id);
    const [c1] = await db.insert(schema.city).values({ stateId, name: `Pune ${stamp}` }).returning();
    cityId = c1!.id;
    const [c2] = await db.insert(schema.city).values({ stateId: st2!.id, name: `Elsewhere ${stamp}` }).returning();
    otherCityId = c2!.id;
    auth.ctx = {
      user: { id: userId, name: "Front Desk", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Front Desk", roleKey: null, roleName: "Front Desk" },
      branch: null,
      access: { modules: ["vehicles", "customers"], permissions: { vehicles: ["view", "create"], customers: ["view", "create"] } },
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    if (stateIds.length) {
      await db.delete(schema.city).where(inArray(schema.city.stateId, stateIds));
      await db.delete(schema.state).where(inArray(schema.state.id, stateIds));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("creates the customer and the vehicle together, with ownership and both log entries", async () => {
    auth.rights = new Set(["vehicles.create", "customers.create"]);
    const { createCustomerWithVehicle } = await import("@bms-carvolf/core/features/customers/customer-vehicle-actions");
    const r = await createCustomerWithVehicle(input());
    if (!r.ok || !("vehicleId" in r.data)) throw new Error(JSON.stringify(r));
    expect(r.data).toMatchObject({ customerName: "Karan Patil", customerCode: "CU-0001", registrationNo: "MH12-AB-3456", make: "Hyundai" });

    const [c] = await db.select().from(schema.customer).where(eq(schema.customer.id, r.data.customerId));
    expect(c).toMatchObject({ phone: "+919820125533", whatsapp: "+919820125533", stateId, cityId, pincode: "411045", gender: "male", dateOfBirth: "1990-04-12" });
    const [v] = await db.select().from(schema.vehicle).where(eq(schema.vehicle.id, r.data.vehicleId));
    expect(v).toMatchObject({ customerId: c!.id, vin: "MALC381CLNM123456", fuel: "petrol", year: 2022, odometerKm: 42_500, colour: "White" });
    expect(await db.select().from(schema.vehicleOwnership).where(eq(schema.vehicleOwnership.vehicleId, v!.id))).toHaveLength(1);
    const logs = await db.select({ t: schema.activityLog.entityType }).from(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
    expect(logs.map((l) => l.t).sort()).toEqual(["customer", "vehicle"]);
  });

  it("warns about a mobile number already in use, then adds on confirmation; refuses a duplicate registration", async () => {
    auth.rights = new Set(["vehicles.create", "customers.create"]);
    const { createCustomerWithVehicle } = await import("@bms-carvolf/core/features/customers/customer-vehicle-actions");
    const dup = await createCustomerWithVehicle(input({ name: "Sneha Patil" }, { registrationNo: "MH 12 CD 1111", vin: "" }));
    expect(dup.ok && "duplicates" in dup.data).toBe(true);
    // The dialog offers "Add to Karan Patil": the match carries the id that links the vehicle to him.
    if (dup.ok && "duplicates" in dup.data) expect(dup.data.duplicates.map((d) => d.name)).toEqual(["Karan Patil"]);
    const ok = await createCustomerWithVehicle({ ...input({ name: "Sneha Patil" }, { registrationNo: "MH 12 CD 1111", vin: "" }), allowDuplicatePhone: true });
    expect(ok.ok && "vehicleId" in ok.data).toBe(true);

    const reg = await createCustomerWithVehicle({ ...input({ name: "Arun Rao", phone: "97000 11111" }, { vin: "" }) });
    expect(reg.ok && "existing" in reg.data).toBe(true);
  });

  it("adds a vehicle to an existing customer without touching the customer", async () => {
    auth.rights = new Set(["vehicles.create"]);
    const { createCustomerWithVehicle } = await import("@bms-carvolf/core/features/customers/customer-vehicle-actions");
    const [karan] = await db.select().from(schema.customer).where(and(eq(schema.customer.garageId, garageId), eq(schema.customer.name, "Karan Patil")));
    const r = await createCustomerWithVehicle({ ...input({ name: "" }, { registrationNo: "MH 12 EF 2222", vin: "" }), existingCustomerId: karan!.id, customer: {} as never });
    if (!r.ok || !("vehicleId" in r.data)) throw new Error(JSON.stringify(r));
    expect(r.data.customerId).toBe(karan!.id);
    expect(await db.select().from(schema.vehicle).where(eq(schema.vehicle.customerId, karan!.id))).toHaveLength(2);
    expect(await db.select().from(schema.customer).where(eq(schema.customer.garageId, garageId))).toHaveLength(2);
  });

  it("needs both rights for a new customer, and checks the city is in the state and the required fields", async () => {
    const { createCustomerWithVehicle } = await import("@bms-carvolf/core/features/customers/customer-vehicle-actions");
    auth.rights = new Set(["vehicles.create"]);
    expect((await createCustomerWithVehicle(input({ phone: "96000 22222" }, { registrationNo: "MH 12 GH 3333", vin: "" }))).ok).toBe(false);

    auth.rights = new Set(["vehicles.create", "customers.create"]);
    const city = await createCustomerWithVehicle(input({ phone: "96000 22222", cityId: otherCityId }, { registrationNo: "MH 12 GH 3333", vin: "" }));
    expect(city.ok).toBe(false);
    if (!city.ok) expect(city.fieldErrors?.["customer.cityId"]?.[0]).toMatch(/selected state/);

    const missing = await createCustomerWithVehicle(input({ phone: "96000 22222", pincode: "" }, { registrationNo: "MH 12 GH 3333", vin: "", fuel: "" as never, odometerKm: "" }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(Object.keys(missing.fieldErrors ?? {})).toEqual(expect.arrayContaining(["customer.pincode", "vehicle.fuel", "vehicle.odometerKm"]));
  });
});
