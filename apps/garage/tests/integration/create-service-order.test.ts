import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { drizzle } from "drizzle-orm/node-postgres";
import { asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { addInspectionPointToSheet, addLine, createServiceOrder, removeInspectionPoint } from "@bms-carvolf/core/features/job-sheets/actions";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CreateServiceOrderInput } from "@bms-carvolf/core/features/job-sheets/create-schema";

/*
 * Create Job Card (one page): the visit and its Job Card with lines in one
 * transaction, priced like an estimate, with parts reserved.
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

describe.skipIf(!url)("create job card (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `cso-${stamp}`;
  let garageId = "";
  let branchId = "";
  let bay1 = "";
  let oil = "";
  let vehicleIds: string[] = [];

  const base = (vehicleId: string): CreateServiceOrderInput => ({
    vehicleId,
    odometerIn: "45,210",
    source: "walk_in",
    complaint: "Periodic service. Front brakes squeal.",
    advisorStaffId: "",
    engineerStaffId: "",
    expectedDate: "2026-12-01",
    allowSecondOpenJob: false,
    services: [{ custom: true, garageServiceId: "", description: "Periodic service", minutes: "90", unitPrice: "2000", taxRate: "1800" }],
    parts: [{ partId: oil, description: "Engine Oil 5W-30", quantity: "4", unitPrice: "500", taxRate: "1800" }],
    charges: [{ kind: "labour", description: "Brake cleaning", unitPrice: "1000", taxRate: "1800" }],
    discountMode: "percent",
    discountValue: "10",
    withGst: true,
    notes: "Keep the old brake pads.",
  });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Front Desk", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `CSO${stamp}`, name: "Create Order Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    // Two bays, out of order: a new job card takes the first by sort order (Bay 1).
    const bays = await db
      .insert(schema.bay)
      .values([
        { garageId, branchId, name: "Bay 2", sortOrder: 2 },
        { garageId, branchId, name: "Bay 1", sortOrder: 1 },
      ])
      .returning();
    bay1 = bays.find((x) => x.name === "Bay 1")!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Rahul Sharma", phone: "+919820125533" }).returning();
    const vs = await db
      .insert(schema.vehicle)
      .values([
        { garageId, customerId: c!.id, make: "Honda", model: "City", registrationNo: "MH-02-AB-1122", registrationKey: "MH02AB1122", qrToken: `qr-cso-${stamp}-1` },
        { garageId, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: "MH-12-CD-5678", registrationKey: "MH12CD5678", qrToken: `qr-cso-${stamp}-2` },
      ])
      .returning();
    vehicleIds = vs.map((v) => v.id);
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 500_00, purchasePrice: 400_00, taxRate: 1800 }).returning();
    oil = p!.id;
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "10", reason: "opening" }));
    auth.ctx = {
      user: { id: userId, name: "Front Desk", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Front Desk", roleKey: null, roleName: "Front Desk" },
      branch: { id: branchId, name: "Test Branch", code: "T1" },
      branches: [{ id: branchId, name: "Test Branch", code: "T1", isPrimary: true }],
      memberships: [],
      platform: null,
      // This garage has Job Card Services on (Garage Features); the next test checks it off.
      access: { modules: ["job_sheets", "job_services"], permissions: { job_sheets: ["view", "create"] } },
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("needs the Job Cards create right", async () => {
    auth.rights = new Set(["job_sheets.view"]);
    const r = await createServiceOrder(base(vehicleIds[0]!));
    expect(r.ok).toBe(false);
  });

  it("refuses service lines when the garage doesn't have Job Card Services", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const ctx = auth.ctx as { access: { modules: string[] } };
    const access = ctx.access;
    ctx.access = { ...access, modules: ["job_sheets"] };
    try {
      const r = await createServiceOrder(base(vehicleIds[0]!));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/Services aren't turned on/);
    } finally {
      ctx.access = access;
    }
  });

  it("opens the visit and the Job Card with priced lines, tasks and reserved parts", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const r = await createServiceOrder(base(vehicleIds[0]!));
    expect(r.ok).toBe(true);
    if (!r.ok || "openJob" in r.data) throw new Error("expected a new Job Card");

    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, r.data.id));
    expect(wo).toMatchObject({ source: "manual", garageId, bayId: bay1 });
    expect(wo!.instructions).toContain("Keep the old brake pads.");
    expect(wo!.expectedDeliveryAt).not.toBeNull();
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, wo!.jobId));
    expect(j).toMatchObject({ stage: "in_service", odometerIn: 45_210, fuelIn: null });
    // Job cards have their own JC series; the Job ID stays the garage code + number.
    expect(wo!.number).toMatch(/^JC-\d{4}$/);
    expect(j!.jobNumber).toMatch(/_\d{4}$/);
    // The km received becomes the vehicle's saved reading, and the next visit's picker starts from it.
    const [veh] = await db.select({ km: schema.vehicle.odometerKm }).from(schema.vehicle).where(eq(schema.vehicle.id, vehicleIds[0]!));
    expect(veh!.km).toBe(45_210);
    const { getVehicleOption } = await import("@bms-carvolf/core/features/check-in/queries");
    expect((await getVehicleOption(garageId, vehicleIds[0]!))?.lastOdometerKm).toBe(45_210);

    const lines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo!.id)).orderBy(asc(schema.workOrderLine.sortOrder));
    expect(lines.map((l) => l.kind)).toEqual(["service", "part", "labour"]);
    // 10% of ₹5,000 spread over the lines: ₹200 + ₹200 + ₹100.
    expect(lines.map((l) => l.discount)).toEqual([200_00, 200_00, 100_00]);
    expect(lines.every((l) => l.taxRate === 1800)).toBe(true);
    const part = lines.find((l) => l.kind === "part")!;
    expect(part.availability).toBe("reserved");
    const level = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId: oil }));
    expect(toMilli(level.reserved)).toBe(4000);

    const tasks = await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, wo!.id)).orderBy(asc(schema.workOrderTask.sortOrder));
    // Service Request points first, then services; labour (Brake cleaning) is a charge, not a task.
    expect(tasks.map((t) => t.title)).toEqual(["Periodic service. Front brakes squeal.", "Periodic service"]);
  });

  it("adds a service with the parts ticked for it on an open Job Card, in one go", async () => {
    auth.rights = new Set(["job_sheets.create", "job_sheets.edit"]);
    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.garageId, garageId));
    const [svc] = await db.insert(schema.garageService).values({ garageId, name: "Oil Change", price: 499_00, minutes: 60 }).returning();
    const r = await addLine(wo!.id, { kind: "service", garageServiceId: svc!.id, quantity: "1", unitPrice: "499", discount: "", parts: [{ partId: oil, quantity: "2" }] });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/Oil Change and 1 part added/) });
    const lines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo!.id)).orderBy(asc(schema.workOrderLine.sortOrder));
    expect(lines.slice(-2).map((l) => [l.kind, l.description, l.quantity, l.unitPrice])).toEqual([
      ["service", "Oil Change", "1.000", 499_00],
      ["part", "Engine Oil 5W-30", "2.000", 500_00], // at the part's selling price
    ]);
    const level = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId: oil }));
    expect(toMilli(level.reserved)).toBe(6000); // 4 from the Job Card + 2 with the service

    // A part from another garage fails the whole addition.
    const before = lines.length;
    const bad = await addLine(wo!.id, { kind: "service", garageServiceId: svc!.id, quantity: "1", unitPrice: "499", discount: "", parts: [{ partId: "00000000-0000-7000-8000-00000000abcd", quantity: "1" }] });
    expect(bad.ok).toBe(false);
    expect(await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo!.id))).toHaveLength(before);
  });

  it("warns about an open job, then charges 0% GST when created without GST", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const again = await createServiceOrder(base(vehicleIds[0]!));
    expect(again.ok && "openJob" in again.data).toBe(true);

    const r = await createServiceOrder({ ...base(vehicleIds[1]!), withGst: false, parts: [], discountValue: "" });
    if (!r.ok || "openJob" in r.data) throw new Error("expected a new Job Card");
    const lines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, r.data.id));
    expect(lines.map((l) => l.taxRate)).toEqual([0, 0]);
  });

  it("refuses duplicate lines and a part from another garage's catalogue", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const dup = await createServiceOrder({ ...base(vehicleIds[1]!), allowSecondOpenJob: true, parts: [base("x").parts[0]!, base("x").parts[0]!] });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(JSON.stringify(dup.fieldErrors)).toMatch(/already on the Job Card/);

    const foreign = await createServiceOrder({ ...base(vehicleIds[1]!), allowSecondOpenJob: true, parts: [{ ...base("x").parts[0]!, partId: "00000000-0000-7000-8000-000000000001" }] });
    expect(foreign.ok).toBe(false);
  });

  it("Super Admin delete removes a Job Card and gives its reserved parts back", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const r = await createServiceOrder({ ...base(vehicleIds[1]!), allowSecondOpenJob: true, services: [], charges: [], discountValue: "" });
    if (!r.ok || "openJob" in r.data) throw new Error(JSON.stringify(r));
    const woId = r.data.id;
    const [held] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, oil));
    const { eraseServiceOrder } = await import("@bms-carvolf/core/features/platform/support/erase-records");
    const gone = await db.transaction((tx) => eraseServiceOrder(tx, garageId, woId, userId));
    expect(gone.label).toBe("Job Card");
    expect(await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, woId))).toHaveLength(0);
    expect(await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId))).toHaveLength(0);
    const [after] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, oil));
    expect(toMilli(held!.reserved) - toMilli(after!.reserved)).toBe(4000);
  });

  it("keeps a typed service and an outside part, billed but not taken from stock", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const [before] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, oil));
    const r = await createServiceOrder({
      ...base(vehicleIds[1]!),
      allowSecondOpenJob: true,
      services: [{ custom: true, garageServiceId: "", description: "Underbody coating", minutes: "", unitPrice: "1500", taxRate: "1800" }],
      parts: [{ partId: "", description: "Wiper blade (customer brand)", quantity: "2", unitPrice: "350", taxRate: "1800" }],
      charges: [],
      discountValue: "",
    });
    if (!r.ok || "openJob" in r.data) throw new Error(JSON.stringify(r));
    const lines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, r.data.id));
    const outside = lines.find((l) => l.description === "Wiper blade (customer brand)")!;
    expect(outside).toMatchObject({ kind: "part", partId: null, availability: null, unitPrice: 350_00 });
    expect(lines.find((l) => l.description === "Underbody coating")).toMatchObject({ kind: "service", garageServiceId: null });
    const [after] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, oil));
    expect(after!.reserved).toBe(before!.reserved);
  });
  it("leaves Work Requested optional and keeps it one point per line", async () => {
    auth.rights = new Set(["job_sheets.create"]);
    const none = await createServiceOrder({ ...base(vehicleIds[1]!), allowSecondOpenJob: true, complaint: "", parts: [], discountValue: "" });
    if (!none.ok || "openJob" in none.data) throw new Error(JSON.stringify(none));
    const [w1] = await db.select({ jobId: schema.workOrder.jobId }).from(schema.workOrder).where(eq(schema.workOrder.id, none.data.id));
    expect((await db.select({ c: schema.job.complaint }).from(schema.job).where(eq(schema.job.id, w1!.jobId)))[0]!.c).toBeNull();

    const points = await createServiceOrder({ ...base(vehicleIds[1]!), allowSecondOpenJob: true, complaint: "  Periodic service \n\n Wipers streak  \n", parts: [], discountValue: "" });
    if (!points.ok || "openJob" in points.data) throw new Error(JSON.stringify(points));
    const [w2] = await db.select({ jobId: schema.workOrder.jobId }).from(schema.workOrder).where(eq(schema.workOrder.id, points.data.id));
    expect((await db.select({ c: schema.job.complaint }).from(schema.job).where(eq(schema.job.id, w2!.jobId)))[0]!.c).toBe("Periodic service\nWipers streak");
  });

  it("records inspection points with a photo on an open Job Card, and removes them with the file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cv-inspect-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    try {
      const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.garageId, garageId)).limit(1);
      const form = (fields: Record<string, string | File>) => {
        const f = new FormData();
        for (const [k, v] of Object.entries(fields)) f.set(k, v);
        return f;
      };
      const png = new File([new Uint8Array(await sharp({ create: { width: 1, height: 1, channels: 4, background: "#1c70d4" } }).png().toBuffer())], "pads.png", { type: "image/png" });

      auth.rights = new Set(["job_sheets.view"]);
      expect((await addInspectionPointToSheet(wo!.id, form({ title: "Front brake pads", result: "issue" }))).ok).toBe(false);

      auth.rights = new Set(["job_sheets.edit"]);
      const missing = await addInspectionPointToSheet(wo!.id, form({ title: " ", result: "" }));
      expect(missing).toMatchObject({ ok: false, fieldErrors: { title: [expect.any(String)], result: [expect.any(String)] } });

      const r = await addInspectionPointToSheet(wo!.id, form({ title: "Front brake pads", result: "issue", note: "Worn to 2 mm.", photo: png }));
      if (!r.ok) throw new Error(r.message);
      const [point] = await db.select().from(schema.workOrderInspectionPoint).where(eq(schema.workOrderInspectionPoint.id, r.data.id));
      expect(point).toMatchObject({ garageId, workOrderId: wo!.id, title: "Front brake pads", result: "issue", note: "Worn to 2 mm.", createdBy: userId });
      expect(point!.photoUrl).toMatch(new RegExp(`^/uploads/garages/${garageId}/inspection/.+\\.png$`));
      const file = path.join(dir, point!.photoUrl!.slice("/uploads/".length));
      expect(existsSync(file)).toBe(true);

      // Locked job cards take no more points.
      await db.update(schema.workOrder).set({ isLocked: true }).where(eq(schema.workOrder.id, wo!.id));
      expect((await addInspectionPointToSheet(wo!.id, form({ title: "Wipers", result: "ok" }))).ok).toBe(false);
      await db.update(schema.workOrder).set({ isLocked: false }).where(eq(schema.workOrder.id, wo!.id));

      const gone = await removeInspectionPoint(wo!.id, point!.id);
      expect(gone.ok).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(await db.select().from(schema.workOrderInspectionPoint).where(eq(schema.workOrderInspectionPoint.id, point!.id))).toHaveLength(0);
    } finally {
      delete process.env.LOCAL_UPLOAD_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
