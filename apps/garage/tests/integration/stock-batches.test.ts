import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq, ne } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, applyCount, applyOpeningCount, ExpiredStockError, issueReservedStock, issueShortStock, receiveStock, reserveStock, setBatchTracking } from "@bms-carvolf/core/server/inventory/stock";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { createPurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { createSupplierReturn, cancelSupplierReturn } from "@bms-carvolf/core/features/inventory/supplier-returns/service";
import { saveTransfer, sendTransfer, settleTransfer, type TransferActor } from "@bms-carvolf/core/features/inventory/transfers/service";

/* Batches with both locks open: the real stock functions against a real database. */
const lock = vi.hoisted(() => ({ batches: true, cost: true }));
vi.mock("@bms-carvolf/config/inventory", () => ({
  get BATCHES_ENABLED() {
    return lock.batches;
  },
  get STOCK_COST_ENABLED() {
    return lock.cost;
  },
}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("stock batches (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 6 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `ba-${stamp}`;
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let supplierId = "";
  let ctx: TransferActor;
  let seq = 0;
  const day = (n: number) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
  const [SOON, LATER, GONE] = [day(20), day(200), day(-1)];

  type S = { garageId: string; branchId: string; partId: string; userId: string };
  async function newPart(trackBatches = true): Promise<S> {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `BA-${++seq}`, name: `Paint ${seq}`, unit: "litre", sellingPrice: 100_00, taxRate: 1800, trackBatches }).returning({ id: schema.part.id });
    return { garageId, branchId: mainId, partId: p!.id, userId };
  }
  type Change = Parameters<typeof adjustStock>[2];
  const move = (s: S, quantity: string, over: Partial<Change> = {}) => db.transaction((tx) => adjustStock(tx, s, { quantity, reason: quantity.startsWith("-") ? "counter_sale" : "purchase_receipt", ...over }));
  const buy = (s: S, quantity: string, batchNo: string | null, expiresOn: string | null = null, unitCost = 50_00) => move(s, quantity, { batch: { batchNo, expiresOn }, unitCost });
  const fit = async (s: S, quantity: string, over: Partial<Parameters<typeof issueReservedStock>[2]> = {}) => {
    const workOrderLineId = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await reserveStock(tx, s, quantity);
      await issueReservedStock(tx, s, { quantity, workOrderLineId, ...over });
    });
    return workOrderLineId;
  };
  const batches = async (s: S) => {
    const rows = await db.select().from(schema.stockBatch).where(and(eq(schema.stockBatch.partId, s.partId), eq(schema.stockBatch.branchId, s.branchId), ne(schema.stockBatch.onHand, "0"))).orderBy(asc(schema.stockBatch.batchNo), asc(schema.stockBatch.expiresOn));
    return Object.fromEntries(rows.map((r) => [r.batchNo ?? "none", Number(r.onHand)]));
  };
  const batchId = async (s: S, batchNo: string) => (await db.select({ id: schema.stockBatch.id }).from(schema.stockBatch).where(and(eq(schema.stockBatch.partId, s.partId), eq(schema.stockBatch.branchId, s.branchId), eq(schema.stockBatch.batchNo, batchNo))))[0]!.id;
  const level = async (s: S) => {
    const [l] = await db.select().from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, s.partId), eq(schema.stockLevel.branchId, s.branchId)));
    return { onHand: Number(l?.onHand ?? 0), value: l?.value ?? 0 };
  };
  const usedBy = async (refId: string) => {
    const rows = await db.select({ no: schema.stockBatch.batchNo, q: schema.stockMovement.quantity }).from(schema.stockMovement).leftJoin(schema.stockBatch, eq(schema.stockBatch.id, schema.stockMovement.batchId)).where(eq(schema.stockMovement.refId, refId)).orderBy(asc(schema.stockBatch.batchNo)); // rows of one move share a time
    return rows.map((r) => [r.no, Number(r.q)]);
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `BA${stamp}`, name: "Paint Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const bs = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = bs.map((x) => x.id) as [string, string];
    const [s] = await db.insert(schema.supplier).values({ garageId, name: "Paint House", isDefault: true }).returning({ id: schema.supplier.id });
    supplierId = s!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Paint Garage", code: `BA${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })),
    };
  });
  beforeEach(() => {
    lock.batches = true;
    lock.cost = true;
  });
  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.supplierReturn).where(eq(schema.supplierReturn.garageId, garageId));
      await db.delete(schema.stockTransfer).where(eq(schema.stockTransfer.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("keeps stock by batch, uses the earliest expiry first, and records which was used", async () => {
    const s = await newPart();
    await buy(s, "5", "B2", LATER);
    await buy(s, "2", "B1", SOON);
    await buy(s, "1", "B1", SOON); // the same batch again is one batch
    expect(await batches(s)).toEqual({ B1: 3, B2: 5 });
    const job = await fit(s, "4");
    expect(await usedBy(job)).toEqual([["B1", -3], ["B2", -1]]);
    expect(await batches(s)).toEqual({ B2: 4 });
    expect(await level(s)).toMatchObject({ onHand: 4 });
    // Two rows, one cost: they add up to the paisa.
    const rows = await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.refId, job));
    expect(rows.reduce((n, r) => n + r.value!, 0)).toBe(-200_00);
  });

  it("lets the person fitting pick another batch", async () => {
    const s = await newPart();
    await buy(s, "2", "B1", SOON);
    await buy(s, "2", "B2", LATER);
    const job = await fit(s, "2", { batches: [{ batchId: await batchId(s, "B2"), quantity: "2" }] });
    expect(await usedBy(job)).toEqual([["B2", -2]]);
    await expect(fit(s, "2", { batches: [{ batchId: await batchId(s, "B2"), quantity: "2" }] })).rejects.toThrow(/Batch B2 doesn't have that much/);
    expect(await batches(s)).toEqual({ B1: 2 });
  });

  it("won't use expired stock without approval; the last day still counts as good", async () => {
    const s = await newPart();
    await buy(s, "3", "OLD", GONE);
    await buy(s, "1", "TODAY", day(0));
    await expect(fit(s, "2")).rejects.toThrow(ExpiredStockError);
    await expect(move(s, "-2")).rejects.toThrow(/3 litres of Paint \d+ can't be used without approval/);
    expect(await level(s)).toMatchObject({ onHand: 4 });
    expect(await usedBy(await fit(s, "2", { allowExpired: true }))).toEqual([["OLD", -1], ["TODAY", -1]]);
    await move(s, "-2", { reason: "damaged" }); // throwing it away needs no approval
    expect(await batches(s)).toEqual({});
  });

  it("puts voided sales and cancelled returns back in the batch they left", async () => {
    const s = await newPart();
    await buy(s, "2", "B1", SOON);
    await buy(s, "5", "B2", LATER);
    const sale = { refType: "invoice", refId: crypto.randomUUID() };
    await move(s, "-3", sale);
    expect(await batches(s)).toEqual({ B2: 4 });
    await move(s, "3", { ...sale, reason: "customer_return" });
    expect(await batches(s)).toEqual({ B1: 2, B2: 5 });
  });

  it("returns to the supplier from the batch the goods came in on", async () => {
    const s = await newPart();
    await buy(s, "2", "B1", SOON);
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId, branchId: mainId, lines: [{ partId: s.partId, quantity: "4", unitCost: 60_00 }] }, "pending"));
    const [line] = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
    await db.transaction((tx) => receiveStock(tx, s, { quantity: "4", unitCost: 60_00, purchaseOrderLineId: line!.id, batch: { batchNo: "B9", expiresOn: LATER } }));
    await db.update(schema.purchaseOrderLine).set({ quantityReceived: "4" }).where(eq(schema.purchaseOrderLine.id, line!.id));
    const r = await db.transaction((tx) => createSupplierReturn(tx, ctx, { source: { kind: "purchase_order", id: po.id }, reason: "damaged", note: undefined, lines: [{ lineId: line!.id, quantity: "3" }] }));
    expect(await batches(s)).toEqual({ B1: 2, B9: 1 });
    await db.transaction((tx) => cancelSupplierReturn(tx, ctx, r.id));
    expect(await batches(s)).toEqual({ B1: 2, B9: 4 });
  });

  it("carries batches between branches, short deliveries included", async () => {
    const s = await newPart();
    const shop = { ...s, branchId: shopId };
    await buy(s, "2", "B1", SOON);
    await buy(s, "5", "B2", LATER, 70_00);
    const t = await db.transaction((tx) => saveTransfer(tx, ctx, null, { fromBranchId: mainId, toBranchId: shopId, note: undefined, lines: [{ partId: s.partId, quantity: "4" }] }));
    await db.transaction((tx) => sendTransfer(tx, ctx, t.id));
    expect(await batches(s)).toEqual({ B2: 3 });
    const [l] = await db.select().from(schema.stockTransferLine).where(eq(schema.stockTransferLine.transferId, t.id));
    const before = await level(s);
    const settle = (kind: "receive" | "bring_back", quantity: string) => db.transaction((tx) => settleTransfer(tx, ctx, t.id, { kind, reason: undefined, lines: [{ lineId: l!.id, quantity }] }));
    await settle("receive", "3");
    expect(await batches(shop)).toEqual({ B1: 2, B2: 1 });
    await settle("bring_back", "1");
    expect(await batches(s)).toEqual({ B2: 4 });
    expect((await level(shop)).value + (await level(s)).value - before.value).toBe(l!.value);
  });

  it("starts with what is there in one unnumbered batch, and empties them when batches are turned off", async () => {
    const s = await newPart(false);
    await buy(s, "6", "IGNORED", SOON);
    await buy({ ...s, branchId: shopId }, "2", null);
    expect(await batches(s)).toEqual({});
    const set = (on: boolean) => db.transaction((tx) => setBatchTracking(tx, s, on));
    await set(true);
    expect([await batches(s), await batches({ ...s, branchId: shopId })]).toEqual([{ none: 6 }, { none: 2 }]);
    await buy(s, "1", "B1", SOON);
    await fit(s, "2");
    expect(await batches(s)).toEqual({ none: 5 });
    await set(false);
    expect(await batches(s)).toEqual({});
    await move(s, "-1");
    await set(true);
    expect(await batches(s)).toEqual({ none: 4 });
    lock.batches = false;
    const other = await newPart(false);
    await expect(db.transaction((tx) => setBatchTracking(tx, other, true))).rejects.toThrow(/aren't available yet/);
  });

  it("recovers when stock moved without batches, as an older app would", async () => {
    const s = await newPart();
    await buy(s, "2", "B1", SOON);
    await buy(s, "4", "B2", LATER);
    lock.batches = false;
    await fit(s, "3");
    expect(await batches(s)).toEqual({ B1: 2, B2: 4 }); // out of step while locked
    lock.batches = true;
    await fit(s, "1");
    expect(await batches(s)).toEqual({ B2: 2 }); // 3 lost to the earliest expiry, then 1
  });

  it("an opening count makes everything counted one unnumbered batch", async () => {
    const s = await newPart();
    await buy(s, "2", "B1", SOON);
    const [c] = await db.insert(schema.stockCount).values({ garageId, branchId: mainId, number: `SC-${stamp}`, kind: "opening", status: "submitted" }).returning({ id: schema.stockCount.id });
    await db.insert(schema.stockCountLine).values({ garageId, countId: c!.id, partId: s.partId, counted: "7", onHandWhenCounted: "0" });
    await db.transaction((tx) => applyOpeningCount(tx, { garageId, branchId: mainId, userId }, { countId: c!.id, note: "SC" }));
    expect(await batches(s)).toEqual({ none: 7 });
  });

  it("always adds up, over long random runs of every kind of movement", async () => {
    let seed = 23;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const names = ["B1", "B2", "B3", null];
    const expiries = [SOON, LATER, null, GONE];
    for (let run = 0; run < 4; run++) {
      const s = await newPart();
      const sales: { refType: string; refId: string; q: string }[] = [];
      for (let i = 0; i < 45; i++) {
        const onHand = toMilli((await level(s)).onHand.toFixed(3));
        const some = fromMilli(1 + rnd(Math.max(onHand, 1)));
        const kind = rnd(9);
        try {
          if (kind <= 2 || onHand <= 0) await buy(s, fromMilli(1 + rnd(4000)), names[rnd(4)]!, expiries[rnd(4)]!, 1000 + rnd(9000));
          else if (kind === 3) await fit(s, some, { allowExpired: rnd(2) === 0 });
          else if (kind === 4) {
            const ref = { refType: "invoice", refId: crypto.randomUUID() };
            await move(s, `-${some}`, ref);
            sales.push({ ...ref, q: some });
          } else if (kind === 5 && sales.length) {
            const { q, ...ref } = sales.pop()!;
            await move(s, q, { ...ref, reason: "customer_return" });
          } else if (kind === 6) await db.transaction((tx) => issueShortStock(tx, s, { quantity: fromMilli(onHand + 1 + rnd(2000)), reservedQuantity: "0", workOrderLineId: crypto.randomUUID() }));
          else if (kind === 7) await db.transaction((tx) => applyCount(tx, s, { difference: rnd(2) ? some : `-${some}`, countId: crypto.randomUUID(), note: "SC" }));
          else await move(s, `-${some}`, { reason: "damaged" });
        } catch (err) {
          if (!(err instanceof ExpiredStockError)) throw err; // refused, and nothing changed
        }
        const l = await level(s);
        const all = await db.select().from(schema.stockBatch).where(eq(schema.stockBatch.partId, s.partId));
        const rows = await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.partId, s.partId));
        const sum = (xs: string[]) => xs.reduce((n, x) => n + toMilli(x), 0);
        expect(sum(all.map((x) => x.onHand))).toBe(toMilli(l.onHand.toFixed(3)));
        expect(sum(rows.map((x) => x.quantity))).toBe(toMilli(l.onHand.toFixed(3)));
        expect(rows.reduce((n, r) => n + r.value!, 0)).toBe(l.value);
        // Each batch holds what its own movements say, and only the unnumbered one can owe.
        for (const x of all) {
          expect(sum(rows.filter((r) => r.batchId === x.id).map((r) => r.quantity))).toBe(toMilli(x.onHand));
          if (x.batchNo || x.expiresOn) expect(toMilli(x.onHand)).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("holds when several people fit and receive at once", async () => {
    const s = await newPart();
    await buy(s, "10", "B1", SOON);
    await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? buy(s, "2", "B2", LATER) : fit(s, "2"))));
    const all = await batches(s);
    expect(Object.values(all).reduce((a, x) => a + x, 0)).toBe((await level(s)).onHand);
    expect((await level(s)).onHand).toBe(10);
  });

  it("changes nothing while locked, even for a part marked for batches", async () => {
    lock.batches = false;
    const s = await newPart();
    await buy(s, "2", "B1", GONE);
    const job = await fit(s, "2");
    expect(await usedBy(job)).toEqual([[null, -2]]);
    expect(await db.$count(schema.stockBatch, eq(schema.stockBatch.partId, s.partId))).toBe(0);
  });
});
