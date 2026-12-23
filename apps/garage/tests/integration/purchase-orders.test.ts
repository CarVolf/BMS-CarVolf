import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { readLevel } from "@bms-carvolf/core/server/inventory/stock";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  createPurchaseOrderDraft,
  placePurchaseOrder,
  PurchaseOrderError,
  receivePurchaseOrder,
  type PoActor,
} from "@bms-carvolf/core/features/inventory/purchase-orders/service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("purchase orders (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `po-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let pads = "";
  let oil = "";
  let ctx: PoActor;
  let poId = "";

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `POT${stamp}`, name: "PO Test Garage" }).returning({ id: schema.garage.id, code: schema.garage.code });
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning({ id: schema.branch.id });
    branchId = b!.id;
    const [p1, p2] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "BP-SW-1102", name: "Brake pads — front", sellingPrice: 1450_00, purchasePrice: 980_00, taxRate: 2800 },
        { garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, taxRate: 1800 },
      ])
      .returning({ id: schema.part.id });
    pads = p1!.id;
    oil = p2!.id;
    await db.insert(schema.supplier).values({ garageId, name: "Maharashtra Auto Parts", phone: "+919876543210", paymentTermsDays: 30, isDefault: true });
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "PO Test Garage", code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
    };
  });

  afterAll(async () => {
    if (garageId) {
      // RESTRICT FKs (line → part, PO → supplier, movement → part) need children gone first.
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  const lines = () =>
    db
      .select({ partId: schema.purchaseOrderLine.partId, ordered: schema.purchaseOrderLine.quantityOrdered, received: schema.purchaseOrderLine.quantityReceived, id: schema.purchaseOrderLine.id, unitCost: schema.purchaseOrderLine.unitCost })
      .from(schema.purchaseOrderLine)
      .where(eq(schema.purchaseOrderLine.purchaseOrderId, poId))
      .orderBy(asc(schema.purchaseOrderLine.sortOrder));
  const status = async () => (await db.select({ s: schema.purchaseOrder.status }).from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, poId)))[0]!.s;
  const level = (partId: string) => db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));

  it("creates a draft with the default supplier, a PO number and part defaults", async () => {
    const po = await db.transaction((tx) =>
      createPurchaseOrderDraft(tx, ctx, { branchId, lines: [{ partId: pads, quantity: "10" }, { partId: oil, quantity: "5.5", unitCost: null }] }),
    );
    poId = po.id;
    expect(po.number).toMatch(/^PO-\d{4}$/);
    const [row] = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, poId));
    expect(row).toMatchObject({ status: "draft", paymentTermsDays: 30 });
    // 10 × ₹980 = ₹9,800 + 28% GST ₹2,744 = ₹12,544; oil unpriced counts as ₹0.
    expect(row).toMatchObject({ subtotal: 9800_00, taxTotal: 2744_00, total: 12544_00 });
    const l = await lines();
    expect(l.map((x) => [x.ordered, x.unitCost])).toEqual([
      ["10.000", 980_00],
      ["5.500", null],
    ]);
  });

  it("won't receive a draft", async () => {
    const [a] = await lines();
    await expect(db.transaction((tx) => receivePurchaseOrder(tx, ctx, poId, [{ lineId: a!.id, quantity: "1" }]))).rejects.toBeInstanceOf(PurchaseOrderError);
  });

  it("receives part of the order", async () => {
    await db.transaction((tx) => placePurchaseOrder(tx, ctx, poId));
    const [a, b] = await lines();
    const r = await db.transaction((tx) =>
      receivePurchaseOrder(tx, ctx, poId, [
        { lineId: a!.id, quantity: "4" },
        { lineId: b!.id, quantity: "2.5" },
      ]),
    );
    expect(r.status).toBe("partially_received");
    expect(await status()).toBe("partially_received");
    expect((await lines()).map((x) => x.received)).toEqual(["4.000", "2.500"]);
    expect((await level(pads)).onHand).toBe("4");
    expect((await level(oil)).onHand).toBe("2.5");
  });

  it("rejects receiving more than remaining and rolls back the whole receipt", async () => {
    const [a, b] = await lines();
    await expect(
      db.transaction((tx) =>
        receivePurchaseOrder(tx, ctx, poId, [
          { lineId: b!.id, quantity: "1" },
          { lineId: a!.id, quantity: "7" }, // only 6 left
        ]),
      ),
    ).rejects.toThrow("Only 6 of Brake pads — front is still to be received.");
    expect((await lines()).map((x) => x.received)).toEqual(["4.000", "2.500"]);
    expect((await level(oil)).onHand).toBe("2.5");
  });

  it("won't cancel once goods are in", async () => {
    await expect(db.transaction((tx) => cancelPurchaseOrder(tx, ctx, poId))).rejects.toThrow(/can't be cancelled/);
  });

  it("receives the rest, prices the unpriced line and marks it received", async () => {
    const [a, b] = await lines();
    const r = await db.transaction((tx) =>
      receivePurchaseOrder(tx, ctx, poId, [
        { lineId: a!.id, quantity: "6" },
        { lineId: b!.id, quantity: "3", unitCost: 410_00 },
      ]),
    );
    expect(r.status).toBe("received");
    expect((await lines()).map((x) => [x.received, x.unitCost])).toEqual([
      ["10.000", 980_00],
      ["5.500", 410_00],
    ]);
    expect((await level(pads)).onHand).toBe("10");
    expect((await level(oil)).onHand).toBe("5.5");
    const ledger = await db
      .select({ q: schema.stockMovement.quantity, reason: schema.stockMovement.reason, refType: schema.stockMovement.refType })
      .from(schema.stockMovement)
      .where(and(eq(schema.stockMovement.garageId, garageId), eq(schema.stockMovement.partId, oil)));
    expect(ledger.map((m) => m.q).sort()).toEqual(["2.500", "3.000"]);
    expect(ledger.every((m) => m.reason === "purchase_receipt" && m.refType === "purchase_order_line")).toBe(true);
    const [po] = await db.select({ total: schema.purchaseOrder.total }).from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, poId));
    // ₹12,544 + 5.5 × ₹410 = ₹2,255 + 18% ₹405.90 → ₹15,204.90 → rounded ₹15,205
    expect(po!.total).toBe(15205_00);
    await expect(db.transaction((tx) => receivePurchaseOrder(tx, ctx, poId, [{ lineId: a!.id, quantity: "1" }]))).rejects.toBeInstanceOf(PurchaseOrderError);
  });

  it("cancels a placed order with nothing received, without touching stock", async () => {
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { branchId, lines: [{ partId: pads, quantity: "2" }] }, "pending"));
    await db.transaction((tx) => cancelPurchaseOrder(tx, ctx, po.id));
    const [row] = await db.select({ s: schema.purchaseOrder.status }).from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, po.id));
    expect(row!.s).toBe("cancelled");
    expect((await level(pads)).onHand).toBe("10");
    const log = await db
      .select({ summary: schema.activityLog.summary })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityId, po.id)));
    expect(log.map((l) => l.summary)).toEqual(expect.arrayContaining([expect.stringMatching(/^Cancelled PO-\d{4}/)]));
  });

  it("creates, places and receives a PO without a supplier when there is no default", async () => {
    await db.update(schema.supplier).set({ isDefault: false }).where(eq(schema.supplier.garageId, garageId));
    try {
      const po = await db.transaction((tx) => createPurchaseOrderDraft(tx, ctx, { branchId, lines: [{ partId: pads, quantity: "1" }] }));
      const [row] = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, po.id));
      expect(row!.supplierId).toBeNull();
      await db.transaction((tx) => placePurchaseOrder(tx, ctx, po.id));
      const [line] = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
      const r = await db.transaction((tx) => receivePurchaseOrder(tx, ctx, po.id, [{ lineId: line!.id, quantity: "1" }]));
      expect(r.status).toBe("received");
      // An explicit supplier id must still exist.
      await expect(
        db.transaction((tx) => createPurchaseOrderDraft(tx, ctx, { supplierId: "01a1d566-0000-7000-8000-000000000000", branchId, lines: [{ partId: pads, quantity: "1" }] })),
      ).rejects.toThrow(/Supplier not found/);
    } finally {
      await db.update(schema.supplier).set({ isDefault: true }).where(eq(schema.supplier.garageId, garageId));
    }
  });
});
