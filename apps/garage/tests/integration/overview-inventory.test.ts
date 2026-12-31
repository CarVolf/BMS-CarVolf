import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { inventoryHeadline, ordersToReceive, partsToReorder } from "@bms-carvolf/core/features/overview/inventory";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("overview: inventory (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  let g = "";
  let other = "";
  let here = "";
  let away = "";
  let ids: Record<string, string> = {};

  beforeAll(async () => {
    const [a, b] = await db.insert(schema.garage).values([{ code: `OVI${stamp}`, name: "Stock Garage" }, { code: `OVJ${stamp}`, name: "Other Garage" }]).returning();
    g = a!.id;
    other = b!.id;
    const [b1, b2, b3] = await db.insert(schema.branch).values([{ garageId: g, code: "T1", name: "Baner" }, { garageId: g, code: "T2", name: "Wakad" }, { garageId: other, code: "T1", name: "Pune" }]).returning();
    here = b1!.id;
    away = b2!.id;
    const parts = await db
      .insert(schema.part)
      .values([
        { garageId: g, partNumber: "PLENTY", name: "Air Filter", sellingPrice: 500_00, purchasePrice: 300_00, reorderLevel: "2" },
        { garageId: g, partNumber: "LOW", name: "Brake Pads", sellingPrice: 900_00, purchasePrice: 600_00, reorderLevel: "5" },
        { garageId: g, partNumber: "HELD", name: "Oil Filter", sellingPrice: 200_00, purchasePrice: 100_00, reorderLevel: "10", isAvailable: false },
        { garageId: g, partNumber: "STARTER", name: "Wiper Blade", sellingPrice: 250_00 }, // never stocked, no reorder level
        { garageId: g, partNumber: "GONE", name: "Archived", sellingPrice: 1_00, reorderLevel: "9", deletedAt: new Date() },
        { garageId: other, partNumber: "THEIRS", name: "Theirs", sellingPrice: 1_00, purchasePrice: 1_00, reorderLevel: "9" },
      ])
      .returning();
    ids = Object.fromEntries(parts.map((p) => [p.partNumber, p.id]));
    await db.insert(schema.stockLevel).values([
      { garageId: g, branchId: here, partId: ids.PLENTY!, onHand: "10" },
      { garageId: g, branchId: here, partId: ids.LOW!, onHand: "4.5", reserved: "1.5" },
      { garageId: g, branchId: here, partId: ids.HELD!, onHand: "3", reserved: "3" }, // all held by job cards
      { garageId: g, branchId: away, partId: ids.LOW!, onHand: "50" },
      { garageId: other, branchId: b3!.id, partId: ids.THEIRS!, onHand: "7" },
    ]);
    const po = (number: string, status: "draft" | "pending" | "partially_received" | "received", expectedDate: string | null, branchId = here, garageId = g) => ({ garageId, branchId, number, status, expectedDate });
    const orders = await db
      .insert(schema.purchaseOrder)
      .values([
        po("PO-NODATE", "pending", null),
        po("PO-LATE", "partially_received", "2026-11-10"),
        po("PO-TODAY", "pending", "2026-11-14"),
        po("PO-DRAFT", "draft", "2026-11-01"),
        po("PO-DONE", "received", "2026-11-01"),
        po("PO-AWAY", "pending", "2026-11-01", away),
        po("PO-THEIRS", "pending", "2026-11-01", b3!.id, other),
      ])
      .returning();
    const order = (n: string) => orders.find((o) => o.number === n)!.id;
    await db.insert(schema.purchaseOrderLine).values([
      { purchaseOrderId: order("PO-LATE"), partId: ids.LOW!, quantityOrdered: "10", quantityReceived: "4", unitCost: 100_00, taxRate: 1800 },
      { purchaseOrderId: order("PO-DRAFT"), partId: ids.LOW!, quantityOrdered: "10", unitCost: 100_00 },
      { purchaseOrderId: order("PO-AWAY"), partId: ids.LOW!, quantityOrdered: "10", unitCost: 100_00 },
    ]);
  });

  afterAll(async () => {
    const garages = [g, other];
    await db.delete(schema.purchaseOrder).where(inArray(schema.purchaseOrder.garageId, garages));
    await db.delete(schema.garage).where(inArray(schema.garage.id, garages));
    await pool.end();
  });

  const track = (trackQuantity: boolean) => db
      .insert(schema.garageSetting)
      .values({ garageId: g, key: "inventory", value: { trackQuantity } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity } } });

  it("counts one branch's stock and orders, never another branch's or garage's", async () => {
    await track(true);
    expect(await inventoryHeadline({ garageId: g, branchId: here }, db)).toEqual({
      trackQuantity: true,
      parts: 4,
      low: 1, // Brake Pads: 3 available of a level of 5
      out: 2, // Oil Filter, all reserved, and the starter part
      stockValue: 3000_00 + 2700_00 + 300_00,
      openOrders: 4,
      awaitingValue: 708_00, // 6 still to come × ₹100 + 18% GST; the draft isn't placed
    });
    expect((await inventoryHeadline({ garageId: g, branchId: away }, db)).openOrders).toBe(1);
  });

  it("lists parts below a set reorder level, furthest below first, without never-stocked starter parts", async () => {
    await track(true);
    const r = await partsToReorder({ garageId: g, branchId: here }, db);
    expect(r.rows.map((p) => [p.partNumber, Number(p.available), Number(p.reorderLevel)])).toEqual([["HELD", 0, 10], ["LOW", 3, 5]]);
    expect(r.total).toBe(2);
  });

  it("reads the hand-set flag where the garage doesn't count stock", async () => {
    await track(false);
    expect(await inventoryHeadline({ garageId: g, branchId: here }, db)).toMatchObject({ trackQuantity: false, parts: 4, low: 0, out: 1, stockValue: 0 });
    expect((await partsToReorder({ garageId: g, branchId: here }, db)).rows.map((p) => [p.partNumber, p.available])).toEqual([["HELD", "0"]]);
  });

  it("lists placed orders, earliest expected first and undated last, and marks late ones", async () => {
    const rows = await ordersToReceive({ garageId: g, branchId: here }, "2026-11-14", db);
    expect(rows.map((r) => [r.number, r.late])).toEqual([["PO-LATE", true], ["PO-TODAY", false], ["PO-NODATE", false]]);
  });
});
