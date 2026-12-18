import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, sum } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, issueReservedStock, issueShortStock, readLevel, releaseStock, reserveStock, StockError } from "@bms-carvolf/core/server/inventory/stock";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("stock service (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 10 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  let garageId = "";
  let s = { garageId: "", branchId: "", partId: "" };

  beforeAll(async () => {
    const [g] = await db.insert(schema.garage).values({ code: `STK${Date.now().toString().slice(-8)}`, name: "Stock Test Garage" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    // These tests count stock (the Parts Catalogue's Track Inventory switch on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning({ id: schema.branch.id });
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00 }).returning({ id: schema.part.id });
    s = { garageId, branchId: b!.id, partId: p!.id };
  });

  afterAll(async () => {
    if (garageId) await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await pool.end();
  });

  const ledgerSum = async () => {
    const [r] = await db
      .select({ total: sum(schema.stockMovement.quantity) })
      .from(schema.stockMovement)
      .where(and(eq(schema.stockMovement.partId, s.partId), eq(schema.stockMovement.branchId, s.branchId)));
    return Number(r?.total ?? 0);
  };

  it("adds opening stock in litres exactly", async () => {
    const level = await db.transaction((tx) => adjustStock(tx, s, { quantity: "10.5", reason: "opening" }));
    expect(level).toEqual({ onHand: "10.5", reserved: "0", available: "10.5" });
  });

  it("never goes below zero under concurrent removals", async () => {
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => db.transaction((tx) => adjustStock(tx, s, { quantity: "-2", reason: "damaged" }))),
    );
    const ok = attempts.filter((a) => a.status === "fulfilled").length;
    expect(ok).toBe(5); // 10.5 → 0.5 after five removals of 2
    const level = await db.transaction((tx) => readLevel(tx, s));
    expect(level.onHand).toBe("0.5");
    expect(await ledgerSum()).toBeCloseTo(0.5, 3);
  });

  it("reserves what's available and reports the shortfall", async () => {
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "3.5", reason: "purchase_receipt" }));
    const r = await db.transaction((tx) => reserveStock(tx, s, "6"));
    expect(r).toMatchObject({ onHand: "4", reserved: "4", available: "0", heldNow: "4", short: "2" });
  });

  it("won't remove reserved stock", async () => {
    await expect(db.transaction((tx) => adjustStock(tx, s, { quantity: "-1", reason: "damaged" }))).rejects.toBeInstanceOf(StockError);
  });

  it("issues reserved stock to a job and releases the rest", async () => {
    const issued = await db.transaction((tx) => issueReservedStock(tx, s, { quantity: "3.5", workOrderLineId: "01a1d566-0000-7000-8000-000000000000" }));
    expect(issued).toEqual({ onHand: "0.5", reserved: "0.5", available: "0" });
    const released = await db.transaction((tx) => releaseStock(tx, s, "0.5"));
    expect(released).toEqual({ onHand: "0.5", reserved: "0", available: "0.5" });
    expect(await ledgerSum()).toBeCloseTo(0.5, 3);
  });

  it("rejects wrong-direction reasons and other garages' parts", async () => {
    await expect(db.transaction((tx) => adjustStock(tx, s, { quantity: "1", reason: "damaged" }))).rejects.toThrow(StockError);
    await expect(
      db.transaction((tx) => adjustStock(tx, { ...s, garageId: "01a1d566-0000-7000-8000-000000000001" }, { quantity: "1", reason: "opening" })),
    ).rejects.toThrow("Part not found");
  });

  it("force close issues past zero, and receipts pay the deficit back", async () => {
    // Level here: on hand 0.5, nothing reserved. Card A holds 0.5; card B needs 2 with nothing held.
    await db.transaction((tx) => reserveStock(tx, s, "0.5"));
    const short = await db.transaction((tx) =>
      issueShortStock(tx, s, { quantity: "2", reservedQuantity: "0", workOrderLineId: "01a1d566-0000-7000-8000-000000000002", note: "Force closed" }),
    );
    expect(short).toEqual({ onHand: "-1.5", reserved: "0.5", available: "-2", issuedShort: "2" });
    expect(await ledgerSum()).toBeCloseTo(-1.5, 3);
    // Removals stay blocked below zero; additions are always allowed.
    await expect(db.transaction((tx) => adjustStock(tx, s, { quantity: "-0.5", reason: "damaged" }))).rejects.toThrow(StockError);
    const back = await db.transaction((tx) => adjustStock(tx, s, { quantity: "1", reason: "purchase_receipt" }));
    expect(back).toEqual({ onHand: "-0.5", reserved: "0.5", available: "-1" });
    // Nothing free to reserve while the store is in deficit.
    const r = await db.transaction((tx) => reserveStock(tx, s, "1"));
    expect(r).toMatchObject({ heldNow: "0", short: "1" });
    await db.transaction((tx) => releaseStock(tx, s, "0.5"));
    expect(await db.transaction((tx) => adjustStock(tx, s, { quantity: "0.5", reason: "purchase_receipt" }))).toEqual({ onHand: "0", reserved: "0", available: "0" });
  });

  it("force close releases the line's own partial reservation", async () => {
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "1", reason: "purchase_receipt" }));
    await db.transaction((tx) => reserveStock(tx, s, "3")); // holds 1, 2 short
    const r = await db.transaction((tx) => issueShortStock(tx, s, { quantity: "3", reservedQuantity: "1", workOrderLineId: "01a1d566-0000-7000-8000-000000000003" }));
    expect(r).toEqual({ onHand: "-2", reserved: "0", available: "-2", issuedShort: "2" });
    await expect(
      db.transaction((tx) => issueShortStock(tx, s, { quantity: "1", reservedQuantity: "1", workOrderLineId: "01a1d566-0000-7000-8000-000000000004" })),
    ).rejects.toThrow(/reserved/);
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "2", reason: "purchase_receipt" }));
  });
});
