import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { approveCustomerEstimate, createEstimateForVehicle, estimateIsInterState, loadEstimateOptions } from "@bms-carvolf/core/features/estimates/actions";
import type { CreateEstimateInput } from "@bms-carvolf/core/features/estimates/create-schema";
import { searchCheckInVehicles } from "@bms-carvolf/core/features/check-in/actions";
import { loadLineOptions } from "@bms-carvolf/core/features/job-sheets/actions";
import { loadAdjustableParts } from "@bms-carvolf/core/features/inventory/parts/actions";

/*
 * Create Estimate from a vehicle: the visit and its first estimate in one transaction, with the
 * vehicle and ownership rules of Create Job Card. Also the lists the forms read when they open.
 */

const url = process.env.TEST_DATABASE_URL;

// Vitest doesn't run Next's "use cache"; the cached service list is read directly.
vi.mock("next/cache", () => ({ revalidateTag: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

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

describe.skipIf(!url)("create estimate from a vehicle (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `cev-${stamp}`;
  const ids = { garage: "", other: "", branch: "", owner: "", buyer: "", part: "", foreignPart: "" };
  let n = 0;

  const newVehicle = async () => {
    n += 1;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId: ids.garage, customerId: ids.owner, make: "Honda", model: "City", registrationNo: `RJ-14-CE-${1000 + n}`, registrationKey: `RJ14CE${1000 + n}`, qrToken: `qr-cev-${stamp}-${n}` })
      .returning();
    await db.insert(schema.vehicleOwnership).values({ garageId: ids.garage, vehicleId: v!.id, customerId: ids.owner });
    return v!.id;
  };
  const input = (vehicleId: string, more: Partial<CreateEstimateInput> = {}): CreateEstimateInput => ({
    vehicleId,
    odometerIn: "45,210",
    source: "walk_in",
    complaint: "Front brakes squeal",
    advisorStaffId: "",
    services: [],
    parts: [{ partId: ids.part, description: "Brake Pads", quantity: "2", unitPrice: "500", taxRate: "1800" }],
    charges: [{ kind: "labour", description: "Brake cleaning", unitPrice: "1000", taxRate: "1800" }],
    discountMode: "amount",
    discountValue: "",
    withGst: true,
    notes: "",
    intent: "draft",
    ...more,
  });
  const jobsOf = (vehicleId: string) => db.select().from(schema.job).where(and(eq(schema.job.garageId, ids.garage), eq(schema.job.vehicleId, vehicleId)));
  const saved = async (i: CreateEstimateInput) => {
    const r = await createEstimateForVehicle(i);
    if (!r.ok || "openJob" in r.data) throw new Error(`expected an estimate: ${JSON.stringify(r)}`);
    return r.data;
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Front Desk", email: `${userId}@example.test` });
    const [g, o] = await db.insert(schema.garage).values([{ code: `CEV${stamp}`, name: "Create Estimate Garage", gstin: "08ABCDE1234F1Z5" }, { code: `CEO${stamp}`, name: "Other Garage" }]).returning();
    ids.garage = g!.id;
    ids.other = o!.id;
    const [b] = await db.insert(schema.branch).values({ garageId: ids.garage, code: "T1", name: "Test Branch" }).returning();
    ids.branch = b!.id;
    const [owner, buyer] = await db
      .insert(schema.customer)
      .values([
        { garageId: ids.garage, code: "CU-0001", name: "Rahul Sharma", phone: "+919820125533" },
        { garageId: ids.garage, code: "CU-0002", name: "Neha Fleet", phone: "+919820125534", gstin: "27ABCDE1234F1Z5" },
      ])
      .returning();
    ids.owner = owner!.id;
    ids.buyer = buyer!.id;
    const [p, f] = await db
      .insert(schema.part)
      .values([
        { garageId: ids.garage, partNumber: "BP-1", name: "Brake Pads", unit: "set", sellingPrice: 500_00, taxRate: 1800 },
        { garageId: ids.other, partNumber: "BP-9", name: "Foreign Pads", unit: "set", sellingPrice: 500_00, taxRate: 1800 },
      ])
      .returning();
    ids.part = p!.id;
    ids.foreignPart = f!.id;
    const [me] = await db.insert(schema.staff).values({ garageId: ids.garage, userId, name: "Front Desk", employeeCode: "E-1", status: "active" }).returning();
    auth.ctx = {
      user: { id: userId, name: "Front Desk", email: `${userId}@example.test` },
      garage: { id: ids.garage, name: g!.name, code: g!.code, status: "active" },
      staff: { id: me!.id, name: "Front Desk", roleKey: null, roleName: "Front Desk" },
      branch: { id: ids.branch, name: "Test Branch", code: "T1" },
      branches: [{ id: ids.branch, name: "Test Branch", code: "T1", isPrimary: true }],
      access: { modules: ["estimates", "job_sheets"], permissions: { estimates: ["view", "create", "edit"] } },
    };
  });

  beforeEach(() => {
    auth.rights = new Set(["estimates.create"]);
  });

  afterAll(async () => {
    if (ids.garage) {
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, ids.garage));
      await db.delete(schema.job).where(eq(schema.job.garageId, ids.garage));
      for (const g of [ids.garage, ids.other]) {
        await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, g));
        await db.delete(schema.garage).where(eq(schema.garage.id, g));
      }
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("needs only the Estimates create right, for the search and the save", async () => {
    const v = await newVehicle();
    auth.rights = new Set(["estimates.view"]);
    expect((await searchCheckInVehicles("RJ-14-CE")).ok).toBe(false);
    expect((await createEstimateForVehicle(input(v))).ok).toBe(false);
    expect((await loadEstimateOptions(v)).ok).toBe(false);
    expect(await jobsOf(v)).toHaveLength(0);
    auth.rights = new Set(["estimates.create"]);
    expect(await searchCheckInVehicles("RJ-14-CE")).toMatchObject({ ok: true, data: [expect.objectContaining({ id: v })] });
  });

  it("opens the visit at Estimate with its draft, and approval opens the job card", async () => {
    const v = await newVehicle();
    const e = await saved(input(v, { intent: "send" }));
    const [j] = await jobsOf(v);
    expect(j).toMatchObject({ stage: "estimate", odometerIn: 45_210, customerId: ids.owner, complaint: "Front brakes squeal", branchId: ids.branch });
    const [row] = await db.select().from(schema.estimate).where(eq(schema.estimate.id, e.id));
    // 2 × ₹500 + ₹1,000, plus 18%.
    expect(row).toMatchObject({ jobId: j!.id, status: "sent", version: 1, total: 2360_00 });
    expect(await db.select().from(schema.workOrder).where(eq(schema.workOrder.jobId, j!.id))).toHaveLength(0);

    auth.rights = new Set(["estimates.edit"]);
    const a = await approveCustomerEstimate(e.id);
    expect(a.ok).toBe(true);
    expect(await db.select().from(schema.workOrder).where(eq(schema.workOrder.jobId, j!.id))).toHaveLength(1);
    expect((await jobsOf(v))[0]!.stage).toBe("in_service");
  });

  it("leaves no visit behind when the estimate can't be saved", async () => {
    const v = await newVehicle();
    // Another garage's part passes the form's checks and is refused inside the transaction, after check-in.
    const r = await createEstimateForVehicle(input(v, { parts: [{ partId: ids.foreignPart, description: "Foreign Pads", quantity: "1", unitPrice: "500", taxRate: "1800" }] }));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/isn't in the parts catalogue/) });
    expect(await jobsOf(v)).toHaveLength(0);
    const none = await createEstimateForVehicle(input(v, { parts: [], charges: [] }));
    expect(none).toMatchObject({ ok: false, fieldErrors: { services: [expect.stringMatching(/at least one/)] } });
    expect(await jobsOf(v)).toHaveLength(0);
  });

  it("points to the open job first, and starts a second only when confirmed", async () => {
    const v = await newVehicle();
    await saved(input(v));
    const [first] = await jobsOf(v);
    expect(await createEstimateForVehicle(input(v))).toEqual({ ok: true, data: { openJob: { id: first!.id, jobNumber: first!.jobNumber } } });
    expect(await jobsOf(v)).toHaveLength(1);
    await saved(input(v, { allowSecondOpenJob: true }));
    expect(await jobsOf(v)).toHaveLength(2);
  });

  it("moves a sold vehicle to its buyer only with the Vehicles edit right, and bills the buyer with IGST", async () => {
    const v = await newVehicle();
    const sold = input(v, { party: "new_owner", partyCustomerId: ids.buyer, expectedOwnerId: ids.owner });
    expect(await createEstimateForVehicle(sold)).toMatchObject({ ok: false, message: expect.stringMatching(/can't change a vehicle's owner/) });
    expect(await jobsOf(v)).toHaveLength(0);

    auth.rights = new Set(["estimates.create", "vehicles.edit"]);
    await saved(sold);
    expect((await jobsOf(v))[0]!.customerId).toBe(ids.buyer);
    const [veh] = await db.select().from(schema.vehicle).where(eq(schema.vehicle.id, v));
    expect(veh!.customerId).toBe(ids.buyer);
    expect(await estimateIsInterState(ids.buyer)).toEqual({ ok: true, data: true });
    expect(await estimateIsInterState(ids.owner)).toEqual({ ok: true, data: false });
  });

  it("records who brought the vehicle and still bills the owner", async () => {
    const v = await newVehicle();
    await saved(input(v, { party: "brought_by", broughtByName: "Suresh Kumar", broughtByPhone: "9829012345", broughtByRelation: "driver" }));
    expect((await jobsOf(v))[0]).toMatchObject({ customerId: ids.owner, broughtByName: "Suresh Kumar", broughtByRelation: "driver" });
  });

  it("reads the pickers' lists on demand, inside the caller's garage, branches and rights", async () => {
    const v = await newVehicle();
    const e = await saved(input(v, { intent: "send" }));
    auth.rights = new Set(["estimates.edit"]);
    const a = await approveCustomerEstimate(e.id);
    if (!a.ok) throw new Error(a.message);
    const wo = a.data.workOrderId;
    expect((await loadLineOptions(wo, "part")).ok).toBe(false);
    expect((await loadAdjustableParts()).ok).toBe(false);

    auth.rights = new Set(["job_sheets.edit", "inventory.edit"]);
    const parts = await loadLineOptions(wo, "part");
    expect(parts.ok && parts.data.parts.map((p) => p.id)).toEqual([ids.part]);
    const services = await loadLineOptions(wo, "service");
    expect(services.ok && services.data.parts).toEqual([]);
    const adjustable = await loadAdjustableParts();
    expect(adjustable.ok && adjustable.data.map((p) => p.id)).toEqual([ids.part]);

    // A card at a branch the person doesn't work at reads as gone.
    const ctx = auth.ctx as { branches: unknown[] };
    const { branches } = ctx;
    ctx.branches = [];
    try {
      expect((await loadLineOptions(wo, "part")).ok).toBe(false);
    } finally {
      ctx.branches = branches;
    }
  });
});
