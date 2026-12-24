import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel, receiveStock, StockError } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { addWorkOrderLines, createWorkOrder, issueReservedParts, removeWorkOrderLine } from "@bms-carvolf/core/features/job-sheets/service";
import { resyncOpenJobCards } from "@bms-carvolf/core/features/job-sheets/stock-mode";

/*
 * Garages that don't count stock (Track Inventory off, the default):
 * nothing is reserved, issued or counted, job cards never wait for parts, and switching the
 * setting re-syncs open job cards.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("stock not counted (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `nostock-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let vehicleId = "";
  let pads = "";
  let woId = "";
  let ctx: ServiceActor;

  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
    return { onHand: toMilli(l.onHand) / 1000, reserved: toMilli(l.reserved) / 1000 };
  };
  const lines = () => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId)).orderBy(asc(schema.workOrderLine.sortOrder));
  const movements = () => db.select().from(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
  const setTracking = (trackQuantity: boolean) =>
    db
      .insert(schema.garageSetting)
      .values({ garageId, key: "inventory", value: { trackQuantity } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity } } });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    // No inventory setting: the garage starts with stock not counted.
    const [g] = await db.insert(schema.garage).values({ code: `NOS${stamp}`, name: "No Stock Garage" }).returning();
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti Suzuki", model: "Swift", registrationNo: "RJ-14-CB-7781", registrationKey: "RJ14CB7781", qrToken: `qr-${stamp}` })
      .returning();
    vehicleId = v!.id;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "BPF-SW", name: "Brake pads — front", sellingPrice: 1450_00, taxRate: 1800 }).returning();
    pads = p!.id;
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Advisor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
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

  it("adds job card parts with no stock and never waits for them", async () => {
    const j = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }));
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId: j.id,
        source: "manual",
        tasks: [],
        lines: [{ kind: "part", partId: pads, description: "Brake pads — front", quantity: "2", unitPrice: 1450_00, taxRate: 1800 }],
      }),
    );
    woId = wo.id;
    expect(wo.status).toBe("received");
    expect(wo.pending).toBe(0);
    const [l] = await lines();
    expect(l!.availability).toBe("reserved");
    expect(await level(pads)).toEqual({ onHand: 0, reserved: 0 });
  });

  it("writes no ledger rows: counter sale and fitting move nothing", async () => {
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "-3", reason: "counter_sale" }));
    await db.transaction((tx) => issueReservedParts(tx, ctx, woId));
    expect(await movements()).toHaveLength(0);
    expect(await level(pads)).toEqual({ onHand: 0, reserved: 0 });
  });

  it("marks a part In Stock when goods come in, and still refuses another garage's part", async () => {
    await db.update(schema.part).set({ isAvailable: false }).where(eq(schema.part.id, pads));
    const poLineId = "00000000-0000-7000-8000-000000000001";
    await db.transaction((tx) => receiveStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "4", purchaseOrderLineId: poLineId }));
    const [p] = await db.select({ isAvailable: schema.part.isAvailable }).from(schema.part).where(eq(schema.part.id, pads));
    expect(p!.isAvailable).toBe(true);
    expect(await movements()).toHaveLength(0);
    await expect(db.transaction((tx) => adjustStock(tx, { garageId: "00000000-0000-7000-8000-0000000000ff", branchId, partId: pads, userId }, { quantity: "1", reason: "opening" }))).rejects.toThrow(StockError);
  });

  it("re-syncs open job cards when tracking is turned on, then off again", async () => {
    // An unfitted part line on the open card (the first line was fitted above), added while stock isn't counted.
    await db.update(schema.workOrder).set({ status: "in_progress", startedAt: new Date() }).where(eq(schema.workOrder.id, woId));
    await db.transaction((tx) =>
      addWorkOrderLines(tx, ctx, woId, { lines: [{ kind: "part", partId: pads, description: "Brake pads — front", quantity: "2", unitPrice: 1450_00, taxRate: 1800 }] }),
    );
    const unfitted = async () => (await lines()).find((x) => x.availability !== "issued")!;
    expect((await unfitted()).availability).toBe("reserved");

    // On, with 1 in stock: the line reserves 1 and goes pending; the card waits for parts.
    await setTracking(true);
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "1", reason: "opening" }));
    expect(await db.transaction((tx) => resyncOpenJobCards(tx, { garageId, userId }, true))).toBe(1);
    let l = await unfitted();
    expect(l.availability).toBe("pending");
    expect(toMilli(l.reservedQuantity)).toBe(1000);
    expect((await level(pads)).reserved).toBe(1);
    expect((await db.select({ s: schema.workOrder.status }).from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!.s).toBe("awaiting_parts");

    // Off again: the real reservation is released first, then the line counts as held.
    expect(await db.transaction((tx) => resyncOpenJobCards(tx, { garageId, userId }, false))).toBe(1);
    await setTracking(false);
    l = await unfitted();
    expect(l.availability).toBe("reserved");
    expect(toMilli(l.reservedQuantity)).toBe(2000);
    expect((await level(pads)).reserved).toBe(0);
    expect((await db.select({ s: schema.workOrder.status }).from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!.s).toBe("in_progress");

    // Removing the line now gives back nothing, and nothing goes wrong.
    await db.transaction((tx) => removeWorkOrderLine(tx, ctx, woId, l.id));
    expect((await level(pads)).reserved).toBe(0);
    expect(await db.select().from(schema.workOrderLine).where(and(eq(schema.workOrderLine.workOrderId, woId), eq(schema.workOrderLine.id, l.id)))).toHaveLength(0);
  });
});
