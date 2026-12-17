import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { createServiceOrder } from "@bms-carvolf/core/features/job-sheets/actions";
import { createCustomerWithVehicle } from "@bms-carvolf/core/features/customers/customer-vehicle-actions";
import { changeVehicleOwner } from "@bms-carvolf/core/features/vehicles/actions";
import { searchVehicles } from "@bms-carvolf/core/features/check-in/queries";
import { searchOwnerOptions } from "@bms-carvolf/core/features/vehicles/queries";
import type { CreateServiceOrderInput } from "@bms-carvolf/core/features/job-sheets/create-schema";

/*
 * Create Job Card, vehicle first: 1. vehicle, 2. customer for the visit, 3. same owner, new owner
 * (ownership history kept) or brought by someone else (owner and billed customer unchanged).
 */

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
  };
});

const DESK = ["job_sheets.create", "vehicles.view", "vehicles.create", "customers.create"];

describe.skipIf(!url)("vehicle-first job card (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `vfj-${stamp}`;
  let garageId = "";
  let ownerId = "";
  let buyerId = "";
  let driverId = "";
  let cityId = "";
  let stateId = "";
  let madeState = false;
  let swiftId = "";
  let cityCarId = "";

  const order = (vehicleId: string, extra: Partial<CreateServiceOrderInput> = {}): CreateServiceOrderInput => ({
    vehicleId,
    odometerIn: "45,210",
    source: "walk_in",
    complaint: "Periodic service",
    advisorStaffId: "",
    engineerStaffId: "",
    expectedDate: "",
    allowSecondOpenJob: true,
    services: [],
    parts: [],
    charges: [],
    discountMode: "amount",
    discountValue: "",
    withGst: true,
    notes: "",
    ...extra,
  });
  const created = (r: Awaited<ReturnType<typeof createServiceOrder>>) => {
    if (!r.ok) throw new Error(r.message);
    if ("openJob" in r.data) throw new Error("unexpected open-job warning");
    return r.data;
  };
  const jobOf = async (workOrderId: string) => {
    const [wo] = await db.select({ jobId: schema.workOrder.jobId }).from(schema.workOrder).where(eq(schema.workOrder.id, workOrderId));
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, wo!.jobId));
    return j!;
  };
  const owners = (vehicleId: string) =>
    db.select().from(schema.vehicleOwnership).where(eq(schema.vehicleOwnership.vehicleId, vehicleId)).orderBy(asc(schema.vehicleOwnership.fromAt));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Front Desk", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `VFJ${stamp}`, name: "Vehicle First Test Garage" }).returning();
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    const [c1, c2, c3] = await db
      .insert(schema.customer)
      .values([
        { garageId, code: "CU-T001", name: "Rahul Sharma", phone: "+919820125533" },
        { garageId, code: "CU-T002", name: "Anita Verma", phone: "+919829012345" },
        // Shares Rahul's number (family phone): listed separately, never merged.
        { garageId, code: "CU-T003", name: "Priya Sharma", phone: "+919820125533" },
      ])
      .returning();
    ownerId = c1!.id;
    buyerId = c2!.id;
    driverId = c3!.id;
    const vs = await db
      .insert(schema.vehicle)
      .values([
        { garageId, customerId: ownerId, make: "Maruti", model: "Swift", registrationNo: "MH-12-CD-5678", registrationKey: "MH12CD5678", vin: "MA3EWDE1S00123456", qrToken: `qr-vfj-${stamp}-1` },
        { garageId, customerId: ownerId, make: "Honda", model: "City", registrationNo: "MH-02-AB-1122", registrationKey: "MH02AB1122", qrToken: `qr-vfj-${stamp}-2` },
      ])
      .returning();
    swiftId = vs[0]!.id;
    cityCarId = vs[1]!.id;
    await db.insert(schema.vehicleOwnership).values(vs.map((v) => ({ garageId, vehicleId: v.id, customerId: ownerId })));

    const [anyCity] = await db.select({ id: schema.city.id, stateId: schema.city.stateId }).from(schema.city).limit(1);
    if (anyCity) {
      cityId = anyCity.id;
      stateId = anyCity.stateId;
    } else {
      const [s] = await db.insert(schema.state).values({ name: `Test State ${stamp}`, code: `T${stamp}`, gstCode: `9${stamp}` }).returning();
      const [ci] = await db.insert(schema.city).values({ stateId: s!.id, name: "Test City" }).returning();
      stateId = s!.id;
      cityId = ci!.id;
      madeState = true;
    }

    auth.ctx = {
      user: { id: userId, name: "Front Desk", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Front Desk", roleKey: null, roleName: "Front Desk" },
      branch: { id: b!.id, name: "Test Branch", code: "T1" },
      branches: [{ id: b!.id, name: "Test Branch", code: "T1", isPrimary: true }],
      memberships: [],
      platform: null,
      access: { modules: ["job_sheets", "vehicles", "customers"], permissions: {} },
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.vehicleOwnership).where(eq(schema.vehicleOwnership.garageId, garageId));
      await db.delete(schema.vehicle).where(eq(schema.vehicle.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    if (madeState) {
      await db.delete(schema.city).where(eq(schema.city.id, cityId));
      await db.delete(schema.state).where(eq(schema.state.id, stateId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("finds a vehicle by registration or VIN, and every vehicle of a customer by mobile", async () => {
    expect((await searchVehicles(garageId, "MH 12 CD 5678")).map((v) => v.id)).toEqual([swiftId]);
    expect((await searchVehicles(garageId, "S00123456")).map((v) => v.id)).toEqual([swiftId]);
    // Scenario 5: the mobile lists both of Rahul's vehicles, each with its current owner.
    const byMobile = await searchVehicles(garageId, "98201 25533");
    expect(byMobile.map((v) => v.id).sort()).toEqual([swiftId, cityCarId].sort());
    expect(byMobile.every((v) => v.customerId === ownerId)).toBe(true);
  });

  it("lists every customer sharing a mobile number instead of merging them", async () => {
    const matches = await searchOwnerOptions(garageId, "9820125533");
    expect(matches.map((m) => m.code).sort()).toEqual(["CU-T001", "CU-T003"]);
  });

  it("scenario 1: registers a new vehicle with a new owner, then opens the job card for them", async () => {
    auth.rights = new Set(DESK);
    const [fuel] = await db.select({ code: schema.fuelMaster.code }).from(schema.fuelMaster).limit(1);
    const reg = await createCustomerWithVehicle({
      existingCustomerId: "",
      allowDuplicatePhone: false,
      customer: {
        type: "individual",
        name: "Vikram Singh",
        companyName: "",
        gstin: "",
        phone: "98765 43210",
        whatsappSame: true,
        whatsapp: "",
        email: "",
        dateOfBirth: "",
        gender: "",
        preferredChannel: "whatsapp",
        addressLine1: "",
        stateId,
        cityId,
        pincode: "302001",
      },
      vehicle: { vin: "", registrationNo: "RJ14AB1234", make: "Hyundai", model: "Creta", variant: "", variantId: "", fuel: fuel!.code, engineNo: "", transmission: "", colour: "", year: "", odometerKm: "12000" },
    });
    if (!reg.ok || !("vehicleId" in reg.data)) throw new Error(reg.ok ? "unexpected duplicate" : reg.message);
    const { vehicleId, customerId } = reg.data;
    expect(await owners(vehicleId)).toHaveLength(1);

    const wo = created(await createServiceOrder(order(vehicleId, { party: "same_owner", expectedOwnerId: customerId, odometerIn: "12000" })));
    const j = await jobOf(wo.id);
    expect(j.customerId).toBe(customerId);
    expect(j.broughtByName).toBeNull();
  });

  it("scenario 2: same owner opens a job card without creating any customer or vehicle", async () => {
    auth.rights = new Set(DESK);
    const count = async () => [
      (await db.select({ id: schema.customer.id }).from(schema.customer).where(eq(schema.customer.garageId, garageId))).length,
      (await db.select({ id: schema.vehicle.id }).from(schema.vehicle).where(eq(schema.vehicle.garageId, garageId))).length,
    ];
    const before = await count();
    const wo = created(await createServiceOrder(order(cityCarId, { party: "same_owner", expectedOwnerId: ownerId, partyCustomerId: ownerId })));
    expect((await jobOf(wo.id)).customerId).toBe(ownerId);
    expect(await count()).toEqual(before);
    expect(await owners(cityCarId)).toHaveLength(1);
  });

  it("refuses Same Owner for a customer who isn't the owner", async () => {
    auth.rights = new Set(DESK);
    const r = await createServiceOrder(order(cityCarId, { party: "same_owner", expectedOwnerId: ownerId, partyCustomerId: buyerId }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/isn't the owner/);
  });

  it("scenario 4: someone else brought it; owner and billed customer stay the same", async () => {
    auth.rights = new Set(DESK);
    // A linked profile: name and mobile come from it, not the client.
    const linked = created(
      await createServiceOrder(order(cityCarId, { party: "brought_by", expectedOwnerId: ownerId, partyCustomerId: driverId, broughtByName: "Ignored", broughtByRelation: "sibling", broughtByAuthorized: true })),
    );
    const j1 = await jobOf(linked.id);
    expect(j1).toMatchObject({ customerId: ownerId, broughtByCustomerId: driverId, broughtByName: "Priya Sharma", broughtByPhone: "+919820125533", broughtByRelation: "sibling", broughtByAuthorized: true });

    // No profile: typed name and mobile, normalised to E.164.
    const typed = created(await createServiceOrder(order(cityCarId, { party: "brought_by", expectedOwnerId: ownerId, broughtByName: "Suresh Kumar", broughtByPhone: "98290 11111", broughtByRelation: "driver" })));
    const j2 = await jobOf(typed.id);
    expect(j2).toMatchObject({ customerId: ownerId, broughtByCustomerId: null, broughtByName: "Suresh Kumar", broughtByPhone: "+919829011111", broughtByRelation: "driver", broughtByAuthorized: null });

    const [veh] = await db.select({ customerId: schema.vehicle.customerId }).from(schema.vehicle).where(eq(schema.vehicle.id, cityCarId));
    expect(veh!.customerId).toBe(ownerId);
    expect(await owners(cityCarId)).toHaveLength(1);

    // Missing relationship or name is refused before anything is written.
    const bad = await createServiceOrder(order(cityCarId, { party: "brought_by", expectedOwnerId: ownerId, broughtByName: "Suresh Kumar", broughtByPhone: "98290 11111" }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.broughtByRelation).toBeDefined();
  });

  it("scenario 3: a new owner needs the vehicles edit right", async () => {
    auth.rights = new Set(DESK);
    const r = await createServiceOrder(order(swiftId, { party: "new_owner", expectedOwnerId: ownerId, partyCustomerId: buyerId }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/can't change a vehicle's owner/);
    const [veh] = await db.select({ customerId: schema.vehicle.customerId }).from(schema.vehicle).where(eq(schema.vehicle.id, swiftId));
    expect(veh!.customerId).toBe(ownerId);
  });

  it("scenario 3: a new owner moves ownership, keeps history and leaves earlier job cards alone", async () => {
    auth.rights = new Set([...DESK, "vehicles.edit"]);
    const earlier = created(await createServiceOrder(order(swiftId, { party: "same_owner", expectedOwnerId: ownerId })));

    const wo = created(await createServiceOrder(order(swiftId, { party: "new_owner", expectedOwnerId: ownerId, partyCustomerId: buyerId })));
    expect((await jobOf(wo.id)).customerId).toBe(buyerId);
    expect((await jobOf(earlier.id)).customerId).toBe(ownerId);

    const [veh] = await db.select({ customerId: schema.vehicle.customerId }).from(schema.vehicle).where(eq(schema.vehicle.id, swiftId));
    expect(veh!.customerId).toBe(buyerId);
    const history = await owners(swiftId);
    expect(history.map((h) => [h.customerId, h.toAt === null])).toEqual([
      [ownerId, false],
      [buyerId, true],
    ]);
    const open = await db
      .select()
      .from(schema.vehicleOwnership)
      .where(and(eq(schema.vehicleOwnership.vehicleId, swiftId), isNull(schema.vehicleOwnership.toAt)));
    expect(open).toHaveLength(1);
  });

  it("refuses a save when the owner changed after the vehicle was picked", async () => {
    auth.rights = new Set([...DESK, "vehicles.edit"]);
    // The advisor picked the Swift while Rahul owned it; it now belongs to Anita.
    const jobs = (await db.select({ id: schema.job.id }).from(schema.job).where(eq(schema.job.garageId, garageId))).length;
    const r = await createServiceOrder(order(swiftId, { party: "same_owner", expectedOwnerId: ownerId }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/owner was changed/);
    expect((await db.select({ id: schema.job.id }).from(schema.job).where(eq(schema.job.garageId, garageId))).length).toBe(jobs);
  });

  it("refuses New Owner for the current owner, and Change Owner still works from the vehicle page", async () => {
    auth.rights = new Set([...DESK, "vehicles.edit"]);
    const r = await createServiceOrder(order(swiftId, { party: "new_owner", expectedOwnerId: buyerId, partyCustomerId: buyerId }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/already owns/);

    const back = await changeVehicleOwner(swiftId, { customerId: ownerId });
    expect(back).toMatchObject({ ok: true, message: expect.stringMatching(/now belongs to Rahul Sharma/) });
    expect((await owners(swiftId)).map((h) => h.customerId)).toEqual([ownerId, buyerId, ownerId]);
  });

  it("scenario 6: registering a registration already in the garage is refused with the existing vehicle", async () => {
    auth.rights = new Set(DESK);
    const [fuel] = await db.select({ code: schema.fuelMaster.code }).from(schema.fuelMaster).limit(1);
    const r = await createCustomerWithVehicle({
      existingCustomerId: buyerId,
      allowDuplicatePhone: false,
      customer: { type: "individual", name: "", companyName: "", gstin: "", phone: "", whatsappSame: true, whatsapp: "", email: "", dateOfBirth: "", gender: "", preferredChannel: "whatsapp", addressLine1: "", stateId: "", cityId: "", pincode: "" },
      vehicle: { vin: "", registrationNo: "mh 02 ab 1122", make: "Honda", model: "City", variant: "", variantId: "", fuel: fuel!.code, engineNo: "", transmission: "", colour: "", year: "", odometerKm: "1000" },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect("existing" in r.data).toBe(true);
  });
});
