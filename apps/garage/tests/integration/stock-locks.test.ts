import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import type { Tx } from "@bms-carvolf/core/server/db/types";
import { adjustStock, lockStocks, setBatchTracking } from "@bms-carvolf/core/server/inventory/stock";
import { issueDraftInvoice, saveInvoiceDraft, voidAndRestock } from "@bms-carvolf/core/features/invoices/drafts";
import { createPurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { checkInVehicle } from "@bms-carvolf/core/features/jobs/service";
import { draftReorders } from "@bms-carvolf/core/features/inventory/reorder/service";
import { addWorkOrderLines, createWorkOrder, lockSheetsWaitingFor, releaseWorkOrderReservations, removeWorkOrderLine, syncWorkOrderLines } from "@bms-carvolf/core/features/job-sheets/service";
import { applyStockTracking } from "@bms-carvolf/core/features/settings/stock-tracking";
import { completeWork, startWorkOrder } from "@bms-carvolf/core/features/job-sheets/workflow";

/*
 * Two people taking the same parts at the same moment, in opposite orders. Postgres cancels one of
 * them (deadlock, 40P01) unless every action locks stock in part id order. PGlite runs one
 * transaction at a time and can't show this: it only means something on a real Postgres, as in CI.
 */
vi.mock("@bms-carvolf/config/inventory", () => ({ STOCK_COST_ENABLED: false, BATCHES_ENABLED: true }));
const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({ ForbiddenError: class extends Error {}, assertCan: async () => auth.ctx, requireModule: async () => auth.ctx }));
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 12;

describe.skipIf(!url)("stock lock order (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 6 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `sl-${stamp}`;
  type Ctx = Parameters<typeof completeWork>[1] & Parameters<typeof issueDraftInvoice>[1];
  let ctx: Ctx;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let parts: string[] = [];
  let stateId = "";
  let seq = 0;

  const level = async (partId: string) => {
    const [l] = await db.select({ onHand: schema.stockLevel.onHand, reserved: schema.stockLevel.reserved }).from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, partId), eq(schema.stockLevel.branchId, branchId)));
    return { onHand: Number(l!.onHand), reserved: Number(l!.reserved) };
  };
  /** Runs them together; any that fails, fails the test with its own error. */
  const together = async (jobs: (() => Promise<unknown>)[]) => {
    const failed = (await Promise.allSettled(jobs.map((j) => j()))).flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    if (failed.length) throw failed[0];
  };
  const visit = async () => {
    const n = ++seq;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `RJ14SL${n}`, registrationKey: `RJ14SL${stamp}${n}`, qrToken: `sl-${stamp}-${n}` }).returning({ id: schema.vehicle.id });
    return (await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 1000 }))).id;
  };
  const lines = (ids: string[]) => ids.map((partId) => ({ kind: "part" as const, partId, description: "Part", quantity: "1", unitPrice: 100_00, taxRate: 1800 }));
  const card = (jobId: string, ids: string[]) => db.transaction((tx) => createWorkOrder(tx, ctx, { jobId, source: "manual", tasks: [], lines: lines(ids) }));
  const sale = (ids: string[]) =>
    db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, { customerId, vehicleId: null, placeOfSupplyStateId: stateId, withGst: true, notes: null, lines: lines(ids).map((l) => ({ ...l, unit: "nos", hsnSac: "8708", discount: 0 })) } as never));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SL${stamp}`, name: "Busy Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true }).returning({ id: schema.branch.id });
    branchId = b!.id;
    await db.insert(schema.state).values({ name: "Rajasthan", code: "RJ", gstCode: "08" }).onConflictDoNothing();
    const [st] = await db.select({ id: schema.state.id }).from(schema.state).where(eq(schema.state.gstCode, "08"));
    stateId = st!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-1", name: "Asha Mehta", phone: "+919820125567" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Busy Garage", code: `SL${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: [{ id: branchId, name: "Main", code: "MAIN", isPrimary: true, products: ["garage", "inventory"] }],
    } as unknown as Ctx;
    const rows = await db.insert(schema.part).values([1, 2, 3, 4].map((n) => ({ garageId, partNumber: `SL-${n}`, name: `Part ${n}`, unit: "nos", sellingPrice: 100_00, taxRate: 1800, isUniversal: true }))).returning({ id: schema.part.id });
    parts = rows.map((r) => r.id).sort();
    for (const partId of parts) await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "1000", reason: "purchase_receipt" }));
  });
  afterAll(async () => {
    if (garageId) {
      for (const t of [schema.purchaseOrder, schema.stockMovement, schema.invoice, schema.workOrder, schema.job, schema.vehicle, schema.customer] as const) await db.delete(t).where(eq(t.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("job cards: adding parts, fitting them and cancelling, in opposite orders", async () => {
    const before = await Promise.all(parts.map(level));
    for (let i = 0; i < ROUNDS; i++) {
      const [a, b, c] = [await visit(), await visit(), await visit()];
      const back = [...parts].reverse();
      const made: { id: string }[] = [];
      await together([async () => made.push(await card(a, parts)), async () => made.push(await card(b, back)), () => card(c, back)]);
      for (const wo of made) await db.transaction((tx) => startWorkOrder(tx, ctx, wo.id));
      await together([...made.map((wo) => () => db.transaction((tx) => completeWork(tx, ctx, wo.id, { qc: true }))), () => db.transaction((tx) => releaseWorkOrderReservations(tx, ctx, c, "cancelled"))]);
    }
    const after = await Promise.all(parts.map(level));
    expect(after).toEqual(before.map((l) => ({ onHand: l.onHand - 2 * ROUNDS, reserved: 0 })));
  }, 60_000);

  it("counter sales: issuing and voiding, against a job card taking the same parts", async () => {
    const before = await Promise.all(parts.map(level));
    for (let i = 0; i < ROUNDS; i++) {
      const [first, second, jobId] = [await sale(parts), await sale([...parts].reverse()), await visit()];
      const issue = (id: string) => () => db.transaction((tx) => issueDraftInvoice(tx, ctx, id));
      await issue(first.id)();
      await together([issue(second.id), () => db.transaction((tx) => voidAndRestock(tx, ctx, first.id, "Wrong customer")), () => card(jobId, parts)]);
    }
    const after = await Promise.all(parts.map(level));
    expect(after).toEqual(before.map((l) => ({ onHand: l.onHand - ROUNDS, reserved: l.reserved + ROUNDS })));
  }, 60_000);

  it("deleting parts while they are being sold", async () => {
    const { deleteParts } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    auth.ctx = { ...ctx, branch: { id: branchId, name: "Main", code: "MAIN" } };
    const made = await db.insert(schema.part).values([4, 3, 2, 1].map((n) => ({ garageId, partNumber: `SL-D${n}`, name: `Old part ${n}`, unit: "nos", sellingPrice: 100_00, taxRate: 1800, isUniversal: true }))).returning({ id: schema.part.id });
    const old = made.map((m) => m.id).sort();
    // Names run against the ids, as they can in a real catalogue. Set here: ids made in one millisecond sort at random.
    for (const [i, id] of old.entries()) await db.update(schema.part).set({ name: `Old part ${old.length - i}` }).where(eq(schema.part.id, id));
    for (const partId of old) await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "5", reason: "purchase_receipt" }));
    // A sale halfway through its parts when the delete arrives.
    let removal: ReturnType<typeof deleteParts> | undefined;
    await db.transaction(async (tx) => {
      const sell = (partId: string) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "-1", reason: "counter_sale" });
      await lockStocks(tx, { garageId, branchId }, old);
      await sell(old[0]!);
      removal = deleteParts({ ids: old });
      await new Promise((r) => setTimeout(r, 300)); // long enough for it to be waiting on the sale
      for (const partId of old.slice(1)) await sell(partId);
    });
    expect(await removal).toMatchObject({ ok: true, data: { archived: 4, deleted: 4, kept: 0 } });
    for (const partId of old) expect((await level(partId)).onHand).toBe(4);
  }, 60_000);

  /** Refusals are fine here; being cancelled by Postgres is not. */
  const noDeadlock = async (jobs: Promise<unknown>[]) => {
    for (const r of await Promise.allSettled(jobs)) if (r.status === "rejected") expect(`${(r.reason as Error).message} ${String((r.reason as Error).cause ?? "")}`).not.toMatch(/deadlock/);
  };
  const somePart = async (name: string) => (await db.insert(schema.part).values({ garageId, partNumber: `SL-X${++seq}`, name, unit: "nos", sellingPrice: 100_00, taxRate: 1800, isUniversal: true }).returning({ id: schema.part.id }))[0]!.id;

  it("deleting parts while one of them is received for the first time", async () => {
    const { deleteParts } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    auth.ctx = { ...ctx, branch: { id: branchId, name: "Main", code: "MAIN" } };
    const at = (partId: string) => ({ garageId, branchId, partId, userId });
    const [fresh, stocked] = [await somePart("Fresh"), await somePart("Stocked")];
    await db.transaction((tx) => adjustStock(tx, at(stocked), { quantity: "5", reason: "purchase_receipt" }));
    const wait = () => new Promise((r) => setTimeout(r, 200));
    let others: Promise<unknown>[] = [];
    await db.transaction(async (tx) => {
      await adjustStock(tx, at(stocked), { quantity: "-1", reason: "counter_sale" });
      const removal = deleteParts({ ids: [fresh, stocked] });
      await wait();
      const receipt = db.transaction(async (t) => {
        await lockStocks(t, { garageId, branchId }, [fresh, stocked]);
        for (const partId of [fresh, stocked]) await adjustStock(t, at(partId), { quantity: "1", reason: "purchase_receipt" });
      });
      others = [removal, receipt];
      void Promise.allSettled(others);
      await wait();
    });
    await noDeadlock(others);
    expect(await others[0]).toMatchObject({ ok: true });
  }, 60_000);

  it("deleting parts while drafts and orders for them are being saved", async () => {
    const { deleteParts } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    auth.ctx = { ...ctx, branch: { id: branchId, name: "Main", code: "MAIN" } };
    const [sup] = await db.insert(schema.supplier).values({ garageId, name: "City Spares" }).returning({ id: schema.supplier.id });
    for (let i = 0; i < 8; i++) {
      const ids: string[] = [];
      for (let n = 0; n < 25; n++) ids.push(await somePart(`Draft part ${n}`));
      const back = [...ids].sort().reverse();
      const order = () => db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId: sup!.id, branchId, lines: back.map((partId) => ({ partId, quantity: "1", unitCost: 1_00 })) }, "draft"));
      const removed: { ok: boolean; message?: string }[] = [];
      const removal = async () => {
        await new Promise((r) => setTimeout(r, i)); // land at a different point of the save each time
        removed.push(await deleteParts({ ids }));
      };
      await noDeadlock([sale(back), order(), removal(), sale(ids)]);
      expect(removed).toMatchObject([{ ok: true }]); // it waits its turn, and never loses the race
    }
  }, 60_000);

  /**
   * Runs `work` and, just before its first query that matches, starts `rival` and lets it get as far
   * as it can: the worst moment, every time. Both must come through without Postgres cancelling one.
   */
  async function crossed(at: (sql: string) => boolean, work: (tx: Tx) => Promise<unknown>, rival: () => Promise<unknown>) {
    const client = await pool.connect();
    const real = client.query.bind(client) as (...a: unknown[]) => unknown;
    let other: Promise<unknown> | undefined;
    (client as { query: unknown }).query = async (q: string | { text?: string }, ...rest: unknown[]) => {
      if (!other && at(typeof q === "string" ? q : (q.text ?? ""))) {
        other = rival();
        void other.catch(() => undefined);
        await new Promise((done) => setTimeout(done, 150));
      }
      return real(q, ...rest);
    };
    try {
      await (drizzle(client, { schema, casing: "snake_case" }) as unknown as Db).transaction(work);
      expect(other, "the moment to cross never came").toBeDefined();
      const r = (await other) as { message?: string } | undefined;
      expect(r?.message ?? "").not.toMatch(/just used/); // what a delete says when it lost to a deadlock
    } finally {
      (client as { query: unknown }).query = real;
      client.release();
    }
  }
  const deleting = async (ids: string[]) => {
    const { deleteParts } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    auth.ctx = { ...ctx, branch: { id: branchId, name: "Main", code: "MAIN" } };
    return () => deleteParts({ ids });
  };
  /** Two parts in id order, each with stock or without. */
  const twoParts = async (stocked: [boolean, boolean], over: { isAvailable?: boolean } = {}) => {
    const rows = await db.insert(schema.part).values([1, 2].map(() => ({ garageId, partNumber: `SL-Y${++seq}`, name: `Part ${seq}`, unit: "nos", sellingPrice: 100_00, taxRate: 1800, isUniversal: true, ...over }))).returning({ id: schema.part.id });
    const ids = rows.map((x) => x.id).sort() as [string, string];
    for (const [i, partId] of ids.entries()) if (stocked[i]) await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "10", reason: "purchase_receipt" }));
    return ids;
  };
  const savesLine = (q: string) => q.startsWith('insert into "work_order_line"');

  describe("a delete that arrives halfway through a job card change", () => {
    const fitted = (woId: string, partId: string) => db.update(schema.workOrderLine).set({ availability: "issued", reservedQuantity: "0" }).where(and(eq(schema.workOrderLine.workOrderId, woId), eq(schema.workOrderLine.partId, partId)));
    beforeAll(async () => {
      await db.insert(schema.supplier).values({ garageId, name: "Default Spares", isDefault: true });
    });

    it("adding a part to a card that already holds another", async () => {
      const [a, b] = await twoParts([true, true]);
      const wo = await card(await visit(), [a]);
      await crossed(savesLine, (tx) => addWorkOrderLines(tx, ctx, wo.id, { lines: lines([b]) }), await deleting([a, b]));
    });

    it("adding a part to a card waiting for another", async () => {
      const [a, b] = await twoParts([false, true]);
      const wo = await card(await visit(), [a]);
      await crossed((q) => q.includes("coalesce(max("), (tx) => addWorkOrderLines(tx, ctx, wo.id, { lines: lines([b]) }), await deleting([a, b]));
    });

    it("removing one of two parts", async () => {
      const [a, b] = await twoParts([true, true]);
      const wo = await card(await visit(), [a, b]);
      const [line] = await db.select().from(schema.workOrderLine).where(and(eq(schema.workOrderLine.workOrderId, wo.id), eq(schema.workOrderLine.partId, b)));
      await crossed((q) => q.startsWith('delete from "work_order_line"'), (tx) => removeWorkOrderLine(tx, ctx, wo.id, line!.id), await deleting([a, b]));
    });

    it("bringing a card in line with an estimate that leaves out a fitted part", async () => {
      const [a, b] = await twoParts([true, true]);
      const wo = await card(await visit(), [a]);
      await fitted(wo.id, a);
      await crossed(savesLine, (tx) => syncWorkOrderLines(tx, ctx, wo.id, lines([b])), await deleting([a, b]));
    });

    it("finishing a reopened card without QC, one part fitted before", async () => {
      const [a, b] = await twoParts([true, true]);
      const wo = await card(await visit(), [a, b]);
      await db.transaction((tx) => startWorkOrder(tx, ctx, wo.id));
      await fitted(wo.id, a);
      await crossed((q) => q.startsWith('insert into "stock_movement"'), (tx) => completeWork(tx, ctx, wo.id, { qc: false }), await deleting([a, b]));
    });
  });

  it("deleting parts while the Reorder List drafts them for two suppliers", async () => {
    const [a, b] = await twoParts([false, false]);
    const sups = await db.insert(schema.supplier).values([1, 2].map((n) => ({ garageId, name: `Reorder ${n}` }))).returning({ id: schema.supplier.id });
    const want = [b, a].map((partId, i) => ({ partId, supplierId: sups[i]!.id, quantity: "1", onOrder: "0" }));
    await crossed((q) => q.startsWith('insert into "purchase_order_line"'), (tx) => draftReorders(tx, ctx, branchId, want as never), await deleting([a, b]));
  });

  it("deleting parts while Track Inventory is switched, with job cards at two branches", async () => {
    const [far] = await db.insert(schema.branch).values({ garageId, code: "FAR", name: "Far" }).returning({ id: schema.branch.id });
    const [a, b] = await twoParts([true, true]);
    // The branch taken first holds the later part.
    const [first, second] = [branchId, far!.id].sort();
    for (const [at, partId] of [[first, b], [second, a]] as const) {
      const jobId = await visit();
      await db.update(schema.job).set({ branchId: at }).where(eq(schema.job.id, jobId));
      await card(jobId, [partId]);
    }
    let taken = 0;
    const off = (on: boolean) => (tx: Tx) => applyStockTracking(tx, { garageId, userId }, on);
    await crossed((q) => q.includes("for key share") && ++taken === 2, off(false), await deleting([a, b]));
    await db.transaction(off(true));
  });

  it("two receipts of the same parts in opposite orders, where stock isn't counted", async () => {
    await db.transaction((tx) => applyStockTracking(tx, { garageId, userId }, false));
    try {
      const [a, b] = await twoParts([false, false], { isAvailable: false });
      const receive = (order: string[]) => async (tx: Tx) => {
        const waiting = await lockSheetsWaitingFor(tx, garageId, branchId, order);
        for (const partId of order) await adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "1", reason: "purchase_receipt" });
        expect(waiting).toEqual([]);
      };
      let marked = 0;
      await crossed((q) => q.startsWith('update "part"') && ++marked === 2, receive([a, b]), () => db.transaction(receive([b, a])));
      const now = await db.select({ on: schema.part.isAvailable }).from(schema.part).where(inArray(schema.part.id, [a, b]));
      expect(now).toEqual([{ on: true }, { on: true }]);
    } finally {
      await db.transaction((tx) => applyStockTracking(tx, { garageId, userId }, true));
    }
  });

  it("Track Inventory switched off while job cards are being finished", async () => {
    const flip = (on: boolean) => db.transaction((tx) => applyStockTracking(tx, { garageId, userId }, on));
    for (let i = 0; i < ROUNDS; i++) {
      const made: { id: string }[] = [];
      for (const ids of [parts, [...parts].reverse()]) made.push(await card(await visit(), ids));
      for (const wo of made) await db.transaction((tx) => startWorkOrder(tx, ctx, wo.id));
      await together([() => flip(false), ...made.map((wo) => () => db.transaction((tx) => completeWork(tx, ctx, wo.id, { qc: true })))]);
      await flip(true);
    }
    const held = await db.select({ partId: schema.workOrderLine.partId, reserved: schema.workOrderLine.reservedQuantity }).from(schema.workOrderLine).where(inArray(schema.workOrderLine.partId, parts));
    for (const p of parts) expect((await level(p)).reserved).toBe(held.filter((l) => l.partId === p).reduce((n, l) => n + Number(l.reserved), 0));
  }, 60_000);

  it("turns batches on and off while the part's stock moves, and the batches still add up", async () => {
    const partId = parts[0]!;
    const start = (await level(partId)).onHand;
    const move = () => db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId, userId }, { quantity: "1", reason: "purchase_receipt" }));
    for (let i = 0; i < ROUNDS * 2; i++) {
      await together([move, () => db.transaction((tx) => setBatchTracking(tx, { garageId, partId }, i % 2 === 0)), move, move]);
      const inBatches = await db.select({ onHand: schema.stockBatch.onHand }).from(schema.stockBatch).where(and(eq(schema.stockBatch.garageId, garageId), inArray(schema.stockBatch.partId, [partId])));
      expect(inBatches.reduce((n, b) => n + Number(b.onHand), 0)).toBe(i % 2 === 0 ? (await level(partId)).onHand : 0);
    }
    expect((await level(partId)).onHand).toBe(start + ROUNDS * 6);
  }, 60_000);
});
