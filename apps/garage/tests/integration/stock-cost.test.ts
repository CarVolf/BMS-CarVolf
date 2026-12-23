import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, applyCount, applyOpeningCount, issueReservedStock, issueShortStock, receiveStock, reserveStock } from "@bms-carvolf/core/server/inventory/stock";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { stockReport } from "@bms-carvolf/core/features/reports/queries";

/* Stock carrying its cost, with the lock open: the real stock functions against a real database. */
const lock = vi.hoisted(() => ({ on: true }));
vi.mock("@bms-carvolf/config/inventory", () => ({
  BATCHES_ENABLED: false,
  get STOCK_COST_ENABLED() {
    return lock.on;
  },
}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("stock cost (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 6 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  let garageId = "";
  let branchId = "";
  let otherBranchId = "";
  let seq = 0;

  async function newPart(purchasePrice: number | null = null, unit = "nos") {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `CO-${stamp}-${++seq}`, name: `Part ${seq}`, unit, sellingPrice: 100_00, purchasePrice }).returning({ id: schema.part.id });
    return { garageId, branchId, partId: p!.id };
  }
  type S = Awaited<ReturnType<typeof newPart>>;
  const move = (s: S, quantity: string, over: Partial<Parameters<typeof adjustStock>[2]> = {}) =>
    db.transaction((tx) => adjustStock(tx, s, { quantity, reason: quantity.startsWith("-") ? "counter_sale" : "purchase_receipt", ...over }));
  const buy = (s: S, quantity: string, unitCost: number | null) => move(s, quantity, { unitCost });
  const level = async (s: S) => {
    const [l] = await db.select().from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, s.partId), eq(schema.stockLevel.branchId, s.branchId)));
    return { onHand: Number(l!.onHand), value: l!.value, unitCost: l!.unitCost };
  };
  const ledger = (s: S) => db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.partId, s.partId), eq(schema.stockMovement.branchId, s.branchId))).orderBy(schema.stockMovement.createdAt, schema.stockMovement.id);

  beforeAll(async () => {
    const [g] = await db.insert(schema.garage).values({ code: `CO${stamp}`, name: "Cost Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main" }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [branchId, otherBranchId] = branches.map((b) => b.id) as [string, string];
  });
  beforeEach(() => {
    lock.on = true;
  });
  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await pool.end();
  });

  it("averages receipts, and writes what each movement cost", async () => {
    const s = await newPart();
    await buy(s, "10", 50_00);
    await db.transaction((tx) => receiveStock(tx, s, { quantity: "10", unitCost: 60_00, purchaseOrderLineId: crypto.randomUUID() }));
    await db.transaction((tx) => reserveStock(tx, s, "5"));
    expect(await level(s)).toEqual({ onHand: 20, value: 1100_00, unitCost: 55_00 }); // holding parts changes nothing
    await db.transaction((tx) => issueReservedStock(tx, s, { quantity: "5", workOrderLineId: crypto.randomUUID() }));
    expect(await level(s)).toEqual({ onHand: 15, value: 825_00, unitCost: 55_00 });
    expect((await ledger(s)).map((m) => [m.quantity, m.unitCost, m.value])).toEqual([["10.000", 50_00, 500_00], ["10.000", 60_00, 600_00], ["-5.000", 55_00, -275_00]]);
  });

  it("each branch has its own average", async () => {
    const s = await newPart();
    const shop = { ...s, branchId: otherBranchId };
    await buy(s, "2", 50_00);
    await buy(shop, "2", 80_00);
    expect([(await level(s)).unitCost, (await level(shop)).unitCost]).toEqual([50_00, 80_00]);
  });

  it("brings goods back at what they left at: a voided sale, and a return that was cancelled", async () => {
    const s = await newPart();
    await buy(s, "4", 50_00);
    const sale = { refType: "invoice", refId: crypto.randomUUID() };
    await move(s, "-3", sale); // leaves at 50
    await buy(s, "1", 90_00); // now 70 each
    await move(s, "2", { ...sale, reason: "customer_return" });
    expect(await level(s)).toEqual({ onHand: 4, value: 240_00, unitCost: 60_00 }); // 140 + 2 × 50
    // Damaged stock found again has no document to follow: it comes in at the average.
    await move(s, "1", { reason: "correction" });
    expect((await level(s)).value).toBe(300_00);
  });

  it("picks up stock from before it was costed, at the purchase price", async () => {
    lock.on = false;
    const s = await newPart(40_00);
    await buy(s, "10", 45_00);
    expect(await level(s)).toEqual({ onHand: 10, value: null, unitCost: null });
    expect((await ledger(s))[0]).toMatchObject({ unitCost: 45_00, value: null });
    lock.on = true;
    const report = async () => (await stockReport({ garageId, branchIds: [branchId] }, 100, db)).rows.find((r) => r.partId === s.partId);
    expect(await report()).toMatchObject({ value: 400_00, unitCost: 40_00 }); // the figure shown before
    await buy(s, "10", 60_00);
    expect(await level(s)).toEqual({ onHand: 20, value: 1000_00, unitCost: 50_00 });
    await db.update(schema.part).set({ purchasePrice: 99_00 }).where(eq(schema.part.id, s.partId));
    expect(await report()).toMatchObject({ value: 1000_00, unitCost: 50_00 }); // no longer follows the price list
    // Locked again: cost is dropped as stock moves, never left to go stale.
    lock.on = false;
    expect(await report()).toMatchObject({ value: 1980_00, unitCost: 99_00 });
    await move(s, "-1");
    expect(await level(s)).toEqual({ onHand: 19, value: null, unitCost: null });
  });

  it("starts cost afresh at an opening count", async () => {
    const s = await newPart(40_00);
    await buy(s, "2", 70_00);
    const [c] = await db.insert(schema.stockCount).values({ garageId, branchId, number: `SC-${stamp}`, kind: "opening", status: "submitted" }).returning({ id: schema.stockCount.id });
    await db.insert(schema.stockCountLine).values({ garageId, countId: c!.id, partId: s.partId, counted: "5", onHandWhenCounted: "0" });
    const [u] = await db.insert(schema.user).values({ id: `co-${stamp}`, name: "Owner", email: `co-${stamp}@example.test` }).returning({ id: schema.user.id });
    await db.transaction((tx) => applyOpeningCount(tx, { garageId, branchId, userId: u!.id }, { countId: c!.id, note: "SC" }));
    expect(await level(s)).toEqual({ onHand: 5, value: null, unitCost: null });
    await move(s, "-1");
    expect(await level(s)).toEqual({ onHand: 4, value: 160_00, unitCost: 40_00 });
    await db.delete(schema.user).where(eq(schema.user.id, u!.id));
  });

  it("keeps value and ledger equal through random movements of every kind", async () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 6; run++) {
      const s = await newPart(run % 2 ? 55_00 : null, "litre");
      await buy(s, "3.333", 1000 + rnd(9000));
      for (let i = 0; i < 40; i++) {
        const onHand = toMilli(String((await level(s)).onHand.toFixed(3)));
        const some = fromMilli(1 + rnd(Math.max(onHand, 1)));
        const kind = rnd(7);
        if (kind <= 1 || onHand <= 0) await buy(s, fromMilli(1 + rnd(5000)), rnd(4) ? 1000 + rnd(9000) : null);
        else if (kind === 2) await move(s, `-${some}`, { reason: "damaged" });
        else if (kind === 3) await move(s, `-${fromMilli(onHand)}`);
        else if (kind === 4) {
          await db.transaction(async (tx) => {
            await reserveStock(tx, s, some);
            await issueReservedStock(tx, s, { quantity: some, workOrderLineId: crypto.randomUUID() });
          });
        } else if (kind === 5) await db.transaction((tx) => issueShortStock(tx, s, { quantity: fromMilli(onHand + 1 + rnd(3000)), reservedQuantity: "0", workOrderLineId: crypto.randomUUID() }));
        else await db.transaction((tx) => applyCount(tx, s, { difference: rnd(2) ? some : `-${some}`, countId: crypto.randomUUID(), note: "SC" }));
        const l = await level(s);
        const [sum] = await db
          .select({ q: sql<string>`sum(${schema.stockMovement.quantity})`, v: sql<string>`sum(${schema.stockMovement.value})`, gaps: sql<number>`count(*) filter (where ${schema.stockMovement.value} is null)::int` })
          .from(schema.stockMovement)
          .where(eq(schema.stockMovement.partId, s.partId));
        expect(sum!.gaps).toBe(0);
        expect(Number(sum!.q)).toBeCloseTo(l.onHand, 3);
        expect(Number(sum!.v)).toBe(l.value);
        expect(Math.sign(l.value!)).toBe(Math.sign(l.onHand));
        // Never outside what was ever paid, give or take rounding on tiny quantities.
        if (Math.abs(l.onHand) > 0.1) expect(l.value! / l.onHand).toBeGreaterThan(900);
        if (Math.abs(l.onHand) > 0.1) expect(l.value! / l.onHand).toBeLessThan(10_200);
      }
    }
  });

  it("loses nothing when many people receive and sell at once", async () => {
    const s = await newPart();
    await buy(s, "20", 50_00);
    await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? buy(s, "3", 40_00 + i * 100) : move(s, "-2"))));
    const l = await level(s);
    const rows = await ledger(s);
    expect(l.onHand).toBe(26);
    expect(rows.reduce((n, r) => n + r.value!, 0)).toBe(l.value);
  });
});
