import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock } from "@bms-carvolf/core/server/inventory/stock";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { cancelPurchaseOrder, createPurchaseOrder, placePurchaseOrder, receivePurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { draftReorders, reorderList } from "@bms-carvolf/core/features/inventory/reorder/service";

const url = process.env.TEST_DATABASE_URL;

/* The reorder list: what is due, how much, from whom, and never twice. */
describe.skipIf(!url)("reorder list (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 4 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `ro-${stamp}`;
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let customerId = "";
  let regular = "";
  let other = "";
  let ctx: ServiceActor;
  let seq = 0;

  const track = (on: boolean) =>
    db
      .insert(schema.garageSetting)
      .values({ garageId, key: "inventory", value: { trackQuantity: on } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity: on } } });
  async function newPart(onHand: string, over: Partial<typeof schema.part.$inferInsert> = {}) {
    const n = ++seq;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `RO-${n}`, name: `Part ${n}`, category: "Filters", sellingPrice: 100_00, purchasePrice: 60_00, taxRate: 1800, ...over }).returning({ id: schema.part.id });
    if (Number(onHand) > 0) await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId: p!.id, userId }, { quantity: onHand, reason: "opening" }));
    return p!.id;
  }
  const list = (branchId = mainId) => reorderList(db, { garageId, branchId });
  const row = async (partId: string, branchId = mainId) => (await list(branchId)).rows.find((r) => r.partId === partId);
  const draft = (lines: { partId: string; quantity: string; supplierId?: string; onOrder?: string }[]) =>
    db.transaction((tx) => draftReorders(tx, ctx, mainId, lines.map((l) => ({ supplierId: regular, onOrder: "0", ...l }))));
  const buy = async (partId: string, supplierId: string, unitCost: number, quantity = "1") => {
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId, branchId: mainId, lines: [{ partId, quantity, unitCost }] }, "pending"));
    const [l] = await db.select({ id: schema.purchaseOrderLine.id }).from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
    return { ...po, lineId: l!.id };
  };
  const receive = (po: { id: string; lineId: string }, quantity: string) => db.transaction((tx) => receivePurchaseOrder(tx, ctx, po.id, [{ lineId: po.lineId, quantity }]));
  async function cardFor(partId: string, quantity: string) {
    const n = ++seq;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `RJ14RO${n}`, registrationKey: `RJ14RO${stamp}${n}`, qrToken: `ro-${stamp}-${n}` })
      .returning({ id: schema.vehicle.id });
    const j = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId: mainId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 1000 }));
    return db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: j.id, source: "manual", tasks: [], lines: [{ kind: "part", partId, description: "Part", quantity, unitPrice: 100_00, taxRate: 1800 }] }));
  }
  const draftOf = async (workOrderId: string) => (await db.select({ id: schema.purchaseOrder.id }).from(schema.purchaseOrder).where(and(eq(schema.purchaseOrder.workOrderId, workOrderId), eq(schema.purchaseOrder.status, "draft"))))[0];

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `RO${stamp}`, name: "Reorder Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await track(true);
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    const sups = await db.insert(schema.supplier).values([{ garageId, name: "Regular Spares", isDefault: true }, { garageId, name: "City Spares" }]).returning({ id: schema.supplier.id });
    [regular, other] = sups.map((x) => x.id) as [string, string];
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-1", name: "Asha Mehta", phone: "+919820125588" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Reorder Garage", code: `RO${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
    } as ServiceActor;
  });

  afterAll(async () => {
    if (garageId) {
      const own = eq(schema.job.garageId, garageId);
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.workOrder).where(eq(schema.workOrder.garageId, garageId));
      await db.delete(schema.job).where(own);
      await db.delete(schema.vehicle).where(eq(schema.vehicle.garageId, garageId));
      await db.delete(schema.customer).where(eq(schema.customer.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(inArray(schema.user.id, [userId]));
    await pool.end();
  });

  it("lists parts at or below their level, topped up to the max or twice the level", async () => {
    const withMax = await newPart("2", { reorderLevel: "4", maxLevel: "10" });
    const noMax = await newPart("3", { reorderLevel: "3" });
    const enough = await newPart("5", { reorderLevel: "4" });
    const noLevel = await newPart("0"); // a catalogue import: no level, so not a reorder
    expect(await row(withMax)).toMatchObject({ available: "2", suggested: "8", supplierId: regular, lastCost: 60_00 });
    expect(await row(noMax)).toMatchObject({ suggested: "3" });
    expect(await row(enough)).toBeUndefined();
    expect(await row(noLevel)).toBeUndefined();
    // Each branch has its own shelf.
    expect(await row(enough, shopId)).toMatchObject({ available: "0", suggested: "8" });
  });

  it("counts open orders, drafts and part receipts, and lists the part again if they are cancelled", async () => {
    const partId = await newPart("1", { reorderLevel: "4", maxLevel: "10" });
    const few = await buy(partId, regular, 50_00, "2");
    expect(await row(partId)).toMatchObject({ onOrder: "2", suggested: "7" });
    const rest = await buy(partId, regular, 50_00, "7");
    expect(await row(partId)).toBeUndefined();
    await receive(rest, "3"); // 4 in stock, 2 + 4 still to come
    expect(await row(partId)).toBeUndefined();
    await db.transaction((tx) => cancelPurchaseOrder(tx, ctx, few.id));
    expect(await row(partId)).toBeUndefined(); // 4 + 4 is above the level
  });

  it("doesn't suggest a part again that a job card already drafted an order for", async () => {
    const partId = await newPart("0");
    const card = await cardFor(partId, "3");
    const po = await draftOf(card.id);
    expect(po).toBeDefined();
    expect(await row(partId)).toBeUndefined();
    // Its draft is cancelled: the job is short again, and only by what it needs.
    await db.transaction((tx) => cancelPurchaseOrder(tx, ctx, po!.id));
    expect(await row(partId)).toMatchObject({ waiting: "3", onOrder: "0", reorderLevel: null, suggested: "3" });
    expect((await list()).rows[0]!.partId).toBe(partId); // what stops work comes first
  });

  it("suggests the supplier and price it last came from, unless that supplier is no longer used", async () => {
    const partId = await newPart("0", { reorderLevel: "50" });
    await receive(await buy(partId, regular, 50_00), "1");
    await receive(await buy(partId, other, 55_00), "1");
    expect(await row(partId)).toMatchObject({ supplierId: other, lastCost: 55_00 });
    // Bought over the counter, recorded in Part In.
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId, userId }, { quantity: "1", reason: "purchase_receipt", unitCost: 48_00, refType: "supplier", refId: regular }));
    expect(await row(partId)).toMatchObject({ supplierId: regular, lastCost: 48_00 });
    await receive(await buy(partId, other, 57_00), "1");
    await db.update(schema.supplier).set({ isActive: false }).where(eq(schema.supplier.id, other));
    expect(await row(partId)).toMatchObject({ supplierId: regular });
    await db.update(schema.supplier).set({ isActive: true }).where(eq(schema.supplier.id, other));
  });

  it("drafts one order per supplier at the last price, and takes the parts off the list", async () => {
    const a = await newPart("0", { reorderLevel: "2" });
    const b = await newPart("0", { reorderLevel: "2" });
    const c = await newPart("0", { reorderLevel: "2" });
    await receive(await buy(c, other, 72_00), "1");
    const made = await draft([{ partId: a, quantity: "4" }, { partId: b, quantity: "2.5" }, { partId: c, quantity: "3", supplierId: other }]);
    expect(made).toHaveLength(2);
    const orders = await db
      .select({ supplierId: schema.purchaseOrder.supplierId, status: schema.purchaseOrder.status, branchId: schema.purchaseOrder.branchId, partId: schema.purchaseOrderLine.partId, quantity: schema.purchaseOrderLine.quantityOrdered, unitCost: schema.purchaseOrderLine.unitCost })
      .from(schema.purchaseOrderLine)
      .innerJoin(schema.purchaseOrder, eq(schema.purchaseOrder.id, schema.purchaseOrderLine.purchaseOrderId))
      .where(inArray(schema.purchaseOrder.id, made.map((m) => m.id)));
    expect(orders.every((o) => o.status === "draft" && o.branchId === mainId)).toBe(true);
    expect(orders.find((o) => o.partId === b)).toMatchObject({ supplierId: regular, quantity: "2.500", unitCost: 60_00 });
    expect(orders.find((o) => o.partId === c)).toMatchObject({ supplierId: other, unitCost: 72_00 });
    for (const id of [a, b, c]) expect(await row(id)).toBeUndefined();
    await db.transaction((tx) => placePurchaseOrder(tx, ctx, made[0]!.id));
    expect(await row(a)).toBeUndefined();
  });

  it("won't draft the same list twice, one after the other or together", async () => {
    const a = await newPart("0", { reorderLevel: "2", name: "Air filter" });
    const b = await newPart("0", { reorderLevel: "2" });
    const lines = [{ partId: a, quantity: "4" }];
    const both = await Promise.allSettled([draft(lines), draft(lines)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    // All or nothing: the part nobody ordered isn't drafted alone.
    await expect(draft([...lines, { partId: b, quantity: "4" }])).rejects.toThrow(/Ordered since you opened this list: Air filter\./);
    expect(await row(b)).toMatchObject({ onOrder: "0" });
    // Someone who saw the first order can still add to it on purpose.
    expect(await draft([{ partId: a, quantity: "1", onOrder: "4" }])).toHaveLength(1);
  });

  it("stays inside the garage", async () => {
    const [g] = await db.insert(schema.garage).values({ code: `RX${stamp}`, name: "Other", status: "active" }).returning({ id: schema.garage.id });
    const [theirs] = await db.insert(schema.part).values({ garageId: g!.id, partNumber: "X-1", name: "Theirs", sellingPrice: 1_00, reorderLevel: "5" }).returning({ id: schema.part.id });
    const [sup] = await db.insert(schema.supplier).values({ garageId: g!.id, name: "Their Supplier" }).returning({ id: schema.supplier.id });
    const mine = await newPart("0", { reorderLevel: "2" });
    expect((await list()).rows.some((r) => r.partId === theirs!.id)).toBe(false);
    await expect(draft([{ partId: theirs!.id, quantity: "1" }])).rejects.toThrow(/isn't in the catalogue/);
    await expect(draft([{ partId: mine, quantity: "1", supplierId: sup!.id }])).rejects.toThrow(/Supplier not found/);
    await db.delete(schema.garage).where(eq(schema.garage.id, g!.id));
  });

  it("without counting, lists parts marked Out of Stock until they are ordered, with no quantity", async () => {
    await track(false);
    const out = await newPart("0", { isAvailable: false });
    const inStock = await newPart("0", { reorderLevel: "5" });
    const l = await list();
    expect(l.tracked).toBe(false);
    expect(l.rows.find((r) => r.partId === out)).toMatchObject({ available: null, suggested: null, waiting: "0" });
    expect(l.rows.some((r) => r.partId === inStock)).toBe(false);
    await draft([{ partId: out, quantity: "2" }]);
    expect(await row(out)).toBeUndefined();
    await track(true);
  });
});
