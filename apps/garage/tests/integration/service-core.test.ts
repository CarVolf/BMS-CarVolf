import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { checkInVehicle, JobError, lockJob, returnWithoutRepair, setJobStage, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder, issueReservedParts, removeWorkOrderLine, retryPendingParts, syncWorkOrderLines, WorkOrderError } from "@bms-carvolf/core/features/job-sheets/service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("service journey core (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `svc-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let vehicleId = "";
  let pads = "";
  let oil = "";
  let ctx: ServiceActor;

  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
    return { onHand: toMilli(l.onHand) / 1000, reserved: toMilli(l.reserved) / 1000, available: toMilli(l.available) / 1000 };
  };
  const lines = (woId: string) => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId)).orderBy(asc(schema.workOrderLine.sortOrder));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SVT${stamp}`, name: "Service Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Tata", model: "Nexon", registrationNo: "RJ-14-CB-7781", registrationKey: "RJ14CB7781", qrToken: `qr-${stamp}` })
      .returning();
    vehicleId = v!.id;
    const [p1, p2] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "BP-1", name: "Brake pads — front", sellingPrice: 1450_00, taxRate: 2800 },
        { garageId, partNumber: "EO-1", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, taxRate: 1800 },
      ])
      .returning();
    pads = p1!.id;
    oil = p2!.id;
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Advisor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "1", reason: "opening" }));
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "10", reason: "opening" }));
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  const checkIn = () =>
    db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }));

  it("allocates a Job ID and blocks a second open job for the vehicle", async () => {
    const first = await checkIn();
    expect(first.jobNumber).toBe(`SVT${stamp}_0001`);
    await expect(checkIn()).rejects.toThrow(JobError);
  });

  it("reserves stock for part lines and marks shortfalls pending", async () => {
    const [j] = await db.select().from(schema.job).where(eq(schema.job.garageId, garageId));
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId: j!.id,
        source: "manual",
        tasks: [{ title: "Replace · Front Brake Pads", action: "replace" }],
        lines: [
          { kind: "part", partId: pads, description: "Brake pads — front", quantity: "2", unitPrice: 1450_00, taxRate: 2800 },
          { kind: "part", partId: oil, description: "Engine Oil 5W-30", quantity: "3.5", unitPrice: 520_00, taxRate: 1800 },
          { kind: "labour", description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800 },
        ],
      }),
    );
    expect(wo.number).toBe("JC-0001");
    expect(wo.status).toBe("awaiting_parts");
    expect(wo.pending).toBe(1);
    const ls = await lines(wo.id);
    expect(ls[0]!.availability).toBe("pending");
    expect(toMilli(ls[0]!.reservedQuantity)).toBe(1000);
    expect(ls[1]!.availability).toBe("reserved");
    expect(toMilli(ls[1]!.reservedQuantity)).toBe(3500);
    expect((await level(pads)).reserved).toBe(1);
    expect((await level(oil)).available).toBe(6.5);
    await expect(db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: j!.id, source: "manual", tasks: [], lines: [] }))).rejects.toThrow(WorkOrderError);

    // Stock arrives → retry fills the pending line and the sheet leaves awaiting_parts.
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "4", reason: "correction" }));
    expect(await db.transaction((tx) => retryPendingParts(tx, ctx, wo.id))).toBe(1);
    const [after] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, wo.id));
    expect(after!.status).toBe("received");
    expect((await level(pads)).reserved).toBe(2);
  });

  it("syncs to an approved estimate: shrinks, drops and adds lines with reservations", async () => {
    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.garageId, garageId));
    await db.transaction((tx) =>
      syncWorkOrderLines(tx, ctx, wo!.id, [
        { kind: "part", partId: pads, description: "Brake pads — front", quantity: "1", unitPrice: 1450_00, taxRate: 2800 },
        { kind: "labour", description: "Brake service labour", quantity: "1", unitPrice: 700_00, taxRate: 1800 },
        { kind: "service", description: "Wheel alignment", quantity: "1", unitPrice: 500_00, taxRate: 1800 },
      ]),
    );
    const ls = await lines(wo!.id);
    expect(ls.map((l) => l.description)).toEqual(["Brake pads — front", "Brake service labour", "Wheel alignment"]);
    expect(toMilli(ls[0]!.reservedQuantity)).toBe(1000);
    expect(ls[1]!.unitPrice).toBe(700_00);
    expect((await level(pads)).reserved).toBe(1);
    expect((await level(oil)).reserved).toBe(0);
    const tasks = await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, wo!.id));
    expect(tasks.map((t) => t.title)).toContain("Wheel alignment");
  });

  it("issues reserved parts into the ledger and protects fitted lines", async () => {
    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.garageId, garageId));
    expect(await db.transaction((tx) => issueReservedParts(tx, ctx, wo!.id))).toBe(1);
    const padsLevel = await level(pads);
    expect(padsLevel).toMatchObject({ onHand: 4, reserved: 0 });
    const [fitted] = await lines(wo!.id);
    expect(fitted!.availability).toBe("issued");
    await expect(db.transaction((tx) => removeWorkOrderLine(tx, ctx, wo!.id, fitted!.id))).rejects.toThrow(WorkOrderError);
  });

  it("validates stage moves", async () => {
    const [j] = await db.select().from(schema.job).where(eq(schema.job.garageId, garageId));
    await expect(db.transaction(async (tx) => setJobStage(tx, ctx, await lockJob(tx, garageId, j!.id), "delivered"))).rejects.toThrow(JobError);
    const moved = await db.transaction(async (tx) => setJobStage(tx, ctx, await lockJob(tx, garageId, j!.id), "in_service"));
    expect(moved.stage).toBe("in_service");
  });

  it("RWR releases reservations, closes the sheet, and a return visit links back", async () => {
    const [j] = await db.select().from(schema.job).where(eq(schema.job.garageId, garageId));
    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.garageId, garageId));
    await db.transaction((tx) =>
      syncWorkOrderLines(tx, ctx, wo!.id, [
        { kind: "part", partId: pads, description: "Brake pads — front", quantity: "1", unitPrice: 1450_00, taxRate: 2800 },
        { kind: "part", partId: oil, description: "Engine Oil 5W-30", quantity: "4", unitPrice: 520_00, taxRate: 1800 },
      ]),
    );
    expect((await level(oil)).reserved).toBe(4);
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, j!.id, { reason: "cost_too_high" }));
    expect((await level(oil)).reserved).toBe(0);
    const [closed] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, wo!.id));
    expect(closed!.status).toBe("rwr");
    const [rwr] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, j!.id));
    expect(rwr).toMatchObject({ stage: "service_order", reason: "cost_too_high" });

    const back = await checkIn();
    expect(back.reopenedFrom).toBe(j!.jobNumber);
    const [returned] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, j!.id));
    expect(returned).toMatchObject({ followUpStatus: "returned", returnedJobId: back.id });
  });
});
