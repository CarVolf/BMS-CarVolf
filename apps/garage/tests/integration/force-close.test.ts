import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import type { Access } from "@bms-carvolf/authorization/access";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { addSheetLine, completeWork, forceCompleteWork, setTaskStatus, startWorkOrder } from "@bms-carvolf/core/features/job-sheets/workflow";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("force close a job card with parts pending (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `fc-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let oil = "";
  let filter = "";
  let jobId = "";
  let woId = "";
  let ctx: ServiceActor;
  const technician: Access = { modules: ["job_sheets", "qc"], permissions: { job_sheets: ["view", "edit"] } };
  const manager: Access = { modules: ["job_sheets", "qc"], permissions: { job_sheets: ["view", "create", "edit", "settings"] } };

  const level = (partId: string) => db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
  const sheet = async () => (await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!;
  const lines = () => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Workshop Manager", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `FCT${stamp}`, name: "Force Close Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (the Parts Catalogue's Track Inventory switch on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Rahul Deshmukh", phone: "+919822054321" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Hyundai", model: "i20", registrationNo: "MH-14-CD-7788", registrationKey: "MH14CD7788", qrToken: `qr-fc-${stamp}` })
      .returning();
    const [p1, p2] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, purchasePrice: 400_00, taxRate: 1800 },
        { garageId, partNumber: "OF-I20", name: "Oil filter", sellingPrice: 350_00, purchasePrice: 220_00, taxRate: 1800 },
      ])
      .returning();
    oil = p1!.id;
    filter = p2!.id;
    await db.insert(schema.supplier).values({ garageId, name: "Pune Auto Spares", phone: "+919876543210", isDefault: true });
    ctx = {
      user: { id: userId, name: "Workshop Manager", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Workshop Manager", roleKey: null, roleName: "Workshop Manager" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "1.5", reason: "opening" }));
    const j = await db.transaction((tx) =>
      checkInVehicle(tx, ctx, { branchId, customerId: c!.id, vehicleId: v!.id, source: "walk_in", complaint: "Oil change", odometerIn: 18200 }),
    );
    jobId = j.id;
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId,
        source: "manual",
        tasks: [{ title: "Replace · Engine Oil", action: "replace" }],
        lines: [],
      }),
    );
    woId = wo.id;
    await db.transaction((tx) => startWorkOrder(tx, ctx, woId));
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId: oil, description: "Engine Oil 5W-30", quantity: "3.5", unitPrice: 520_00, taxRate: 1800 }));
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId: filter, description: "Oil filter", quantity: "1", unitPrice: 350_00, taxRate: 1800 }));
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("starts with both parts pending and Work Complete blocked", async () => {
    expect((await sheet()).status).toBe("awaiting_parts");
    expect((await lines()).map((l) => [l.description, l.availability, l.reservedQuantity])).toEqual(
      expect.arrayContaining([
        ["Engine Oil 5W-30", "pending", "1.500"],
        ["Oil filter", "pending", "0.000"],
      ]),
    );
    await expect(db.transaction((tx) => completeWork(tx, ctx, woId))).rejects.toThrow(/Waiting for 2 parts/);
  });

  it("needs the Job Cards settings right and a reason", async () => {
    await expect(db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access: technician }, woId, { qc: true, reason: "Customer in a hurry" }))).rejects.toThrow(/settings right/);
    await expect(db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access: manager }, woId, { qc: true, reason: "   " }))).rejects.toThrow(/reason/);
  });

  it("still refuses while a requested service item is open", async () => {
    await expect(db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access: manager }, woId, { qc: true, reason: "Customer in a hurry" }))).rejects.toThrow(/not done/);
    expect(await level(oil)).toMatchObject({ onHand: "1.5", reserved: "1.5" });
  });

  it("issues pending parts anyway, lets stock go negative and records who and why", async () => {
    for (const t of await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, woId))) {
      await db.transaction((tx) => setTaskStatus(tx, ctx, woId, t.id, "done"));
    }
    const r = await db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access: manager }, woId, { qc: true, reason: "Customer brought own filter stock" }));
    expect(r).toMatchObject({ issued: 2, belowZero: 2, completed: false });
    expect((await sheet()).status).toBe("awaiting_qc");
    expect((await lines()).every((l) => l.availability === "issued" && l.reservedQuantity === "0.000")).toBe(true);

    expect(await level(oil)).toEqual({ onHand: "-2", reserved: "0", available: "-2" });
    expect(await level(filter)).toEqual({ onHand: "-1", reserved: "0", available: "-1" });

    const moves = await db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.garageId, garageId), eq(schema.stockMovement.reason, "used_in_service")));
    expect(moves.map((m) => [m.partId, m.quantity]).sort()).toEqual([[filter, "-1.000"], [oil, "-3.500"]].sort());
    expect(moves.every((m) => m.note?.includes("Customer brought own filter stock") && m.createdBy === userId)).toBe(true);

    const [event] = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, "force_closed")));
    expect(event!.message).toMatch(/Force closed .* Engine Oil 5W-30 × 3.5 litres, Oil filter × 1 piece\. Reason: Customer brought own filter stock/);
    const logs = await db
      .select()
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityId, woId), eq(schema.activityLog.actorId, userId)));
    const forced = logs.find((l) => (l.after as { forced?: boolean } | null)?.forced);
    expect(forced?.summary).toMatch(/Force closed .* with 2 pending parts: Customer brought own filter stock/);
    expect((forced!.after as { negativeStockParts: string[] }).negativeStockParts.sort()).toEqual([filter, oil].sort());
  });

  it("receiving the goods pays the deficit back", async () => {
    expect(await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "5", reason: "purchase_receipt" }))).toEqual({
      onHand: "3",
      reserved: "0",
      available: "3",
    });
  });

  it("refuses force close when nothing is pending", async () => {
    // Back in progress with every part issued: force close has nothing to force.
    await db.update(schema.workOrder).set({ status: "in_progress" }).where(eq(schema.workOrder.id, woId));
    await expect(db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access: manager }, woId, { qc: true, reason: "Again" }))).rejects.toThrow(/has no pending parts/);
  });
});
