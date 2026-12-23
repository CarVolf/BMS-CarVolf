import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * A part line left Pending (short when added) takes stock as soon as stock is on the shelf, however
 * it got there: Part In, a manual stock add, or another job card giving its reservation back.
 * Before, only a purchase order receipt retried pending lines.
 */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right: string) => {
    const c = auth.ctx as { access: { permissions: Record<string, string[]> } };
    if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return { ForbiddenError, assertCan: check, requireModule: (m: string) => check(m, "view") };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined }));

describe.skipIf(!url)("pending parts fill from any stock (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `ppf-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let n = 0;
  type Ctx = Parameters<typeof import("@bms-carvolf/core/features/job-sheets/workflow").addSheetLine>[1];
  let ctx: Ctx;

  const newPart = async (name: string) => {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `PPF-${++n}`, name, sellingPrice: 500_00, purchasePrice: 300_00, taxRate: 1800 }).returning();
    return p!.id;
  };
  /** A checked-in visit with an empty job card. */
  const newCard = async () => {
    const { checkInVehicle } = await import("@bms-carvolf/core/features/jobs/service");
    const { createWorkOrder } = await import("@bms-carvolf/core/features/job-sheets/service");
    const i = ++n;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `MH-12-PP-${i}`, registrationKey: `MH12PP${i}${stamp}`, qrToken: `qr-ppf-${stamp}-${i}` })
      .returning();
    const j = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "Service", odometerIn: 1000 }));
    const wo = await db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: j.id, source: "manual", tasks: [], lines: [] }));
    return { woId: wo.id, jobId: j.id };
  };
  const addPart = async (woId: string, partId: string, quantity: string) => {
    const { addSheetLine } = await import("@bms-carvolf/core/features/job-sheets/workflow");
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId, description: "Part", quantity, unitPrice: 500_00, taxRate: 1800 }));
    const [l] = await db.select().from(schema.workOrderLine).where(and(eq(schema.workOrderLine.workOrderId, woId), eq(schema.workOrderLine.partId, partId)));
    return l!;
  };
  const line = async (id: string) => (await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.id, id)))[0]!;
  const status = async (woId: string) => (await db.select({ s: schema.workOrder.status }).from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!.s;
  const reservedEvents = async (jobId: string) =>
    db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, "part_reserved")));
  const stockIn = async (partId: string, quantity: string) => {
    const { adjustStock } = await import("@bms-carvolf/core/server/inventory/stock");
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity, reason: "opening" }));
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `PPF${stamp}`, name: "Pending Parts Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "M1", name: "Main" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Test Customer", phone: "+919800000001" }).returning();
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000004", name: "Store Keeper", roleKey: null, roleName: "Store Keeper" },
    } as Ctx;
    auth.ctx = {
      ...ctx,
      branch: { id: branchId, name: "Main", code: "M1" },
      branches: [{ id: branchId, name: "Main", code: "M1" }],
      access: { modules: ["inventory"], permissions: { inventory: ["view", "create", "edit"] } },
      support: false,
      supportGrant: null,
      platform: null,
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.stockLevel).where(eq(schema.stockLevel.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("Part In reserves a pending line and takes the card out of Pending for Parts", async () => {
    const partId = await newPart("Air filter");
    const { woId, jobId } = await newCard();
    const l = await addPart(woId, partId, "2");
    expect(l.availability).toBe("pending");
    expect(await status(woId)).toBe("awaiting_parts");

    const { recordPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/actions");
    expect(await recordPartIn({ billNo: "77", lines: [{ partId, quantity: "2" }] })).toMatchObject({
      ok: true,
      message: expect.stringContaining("1 pending job card line now reserved"),
    });

    expect(await line(l.id)).toMatchObject({ availability: "reserved", reservedQuantity: "2.000" });
    expect(await status(woId)).not.toBe("awaiting_parts");
    const [e] = await reservedEvents(jobId);
    expect(e!.message).toMatch(/after Part In \(bill 77\)/);
  });

  it("a manual stock add reserves a pending line; only the shortfall is held", async () => {
    const partId = await newPart("Wiper blade");
    await stockIn(partId, "1");
    const { woId } = await newCard();
    const l = await addPart(woId, partId, "3");
    expect(l).toMatchObject({ availability: "pending", reservedQuantity: "1.000" });

    const { adjustPartStock } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    expect(await adjustPartStock({ partId, direction: "add", quantity: "5", reason: "correction" })).toMatchObject({
      ok: true,
      data: { onHand: "6", available: "3" },
      message: expect.stringContaining("1 pending job card line now reserved"),
    });

    expect(await line(l.id)).toMatchObject({ availability: "reserved", reservedQuantity: "3.000" });
    const [lvl] = await db.select().from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, partId), eq(schema.stockLevel.branchId, branchId)));
    expect({ onHand: Number(lvl!.onHand), reserved: Number(lvl!.reserved) }).toEqual({ onHand: 6, reserved: 3 });
  });

  it("removing a part from one card gives its stock to another card waiting on it", async () => {
    const partId = await newPart("Spark plug");
    await stockIn(partId, "1");
    const first = await newCard();
    const held = await addPart(first.woId, partId, "1");
    expect(held.availability).toBe("reserved");
    const second = await newCard();
    const waiting = await addPart(second.woId, partId, "1");
    expect(waiting.availability).toBe("pending");

    const { removeSheetLine } = await import("@bms-carvolf/core/features/job-sheets/workflow");
    await db.transaction((tx) => removeSheetLine(tx, ctx, first.woId, held.id));

    expect(await line(waiting.id)).toMatchObject({ availability: "reserved", reservedQuantity: "1.000" });
    expect(await status(second.woId)).not.toBe("awaiting_parts");
  });

  it("cancelling a visit gives its reserved parts to another card waiting on them", async () => {
    const partId = await newPart("Brake fluid");
    await stockIn(partId, "1");
    const first = await newCard();
    await addPart(first.woId, partId, "1");
    const second = await newCard();
    const waiting = await addPart(second.woId, partId, "1");
    expect(waiting.availability).toBe("pending");

    const { releaseWorkOrderReservations } = await import("@bms-carvolf/core/features/job-sheets/service");
    await db.transaction((tx) => releaseWorkOrderReservations(tx, ctx, first.jobId, "cancelled"));

    expect(await line(waiting.id)).toMatchObject({ availability: "reserved" });
    expect(await status(first.woId)).toBe("cancelled");
  });

  it("removing stock never touches pending lines", async () => {
    const partId = await newPart("Fuse");
    await stockIn(partId, "2");
    const { woId } = await newCard();
    const l = await addPart(woId, partId, "5");
    expect(l).toMatchObject({ availability: "pending", reservedQuantity: "2.000" });

    const { adjustPartStock } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    const r = await adjustPartStock({ partId, direction: "remove", quantity: "1", reason: "damaged" });
    expect(r.ok).toBe(false);
    expect(await line(l.id)).toMatchObject({ availability: "pending", reservedQuantity: "2.000" });
  });
});
