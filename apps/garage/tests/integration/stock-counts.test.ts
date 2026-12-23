import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { checkInVehicle } from "@bms-carvolf/core/features/jobs/service";
import { applyStockTracking } from "@bms-carvolf/core/features/settings/stock-tracking";
import { openingCounts } from "@bms-carvolf/core/features/inventory/stock-counts/opening";
import { garageFeatures } from "@bms-carvolf/core/features/platform/features/queries";
import { FeatureError, setGarageStockTracking, type PlatformActor } from "@bms-carvolf/core/features/platform/features/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import {
  approveStockCount,
  cancelStockCount,
  enterCount,
  removeCountLine,
  sendBackStockCount,
  startStockCount,
  submitStockCount,
  type CountActor,
} from "@bms-carvolf/core/features/inventory/stock-counts/service";

/* Stock counts: differences, not totals, and what a shortage does to job cards. */

/** The screens' queries and actions run as this person; the rights are what the test sets. */
const session = vi.hoisted(() => ({ ctx: null as unknown, rights: [] as string[] }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right = "view") => {
    if (module !== "inventory" || !session.rights.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
    return session.ctx;
  };
  return { ForbiddenError, requireModule: check, assertCan: check };
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("stock counts (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 4 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `sc-${stamp}`;
  const watcherId = `sc-w-${stamp}`;
  let garageId = "";
  let otherGarageId = "";
  let mainId = "";
  let shopId = "";
  let customerId = "";
  let ctx: CountActor;
  let seq = 0;

  const track = (on: boolean) =>
    db
      .insert(schema.garageSetting)
      .values({ garageId, key: "inventory", value: { trackQuantity: on } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity: on } } });
  const scope = (partId: string, branchId = mainId) => ({ garageId, branchId, partId, userId });
  const move = (partId: string, quantity: string) =>
    db.transaction((tx) => adjustStock(tx, scope(partId), { quantity, reason: toMilli(quantity) > 0 ? "purchase_receipt" : "counter_sale" }));
  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, scope(partId)));
    return { onHand: Number(l.onHand), reserved: Number(l.reserved) };
  };
  /** A part with stock, new for each test so tests don't share quantities. */
  async function newPart(onHand: string, over: Partial<typeof schema.part.$inferInsert> = {}) {
    const n = ++seq;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `SC-${n}`, name: `Part ${n}`, category: "Filters", sellingPrice: 100_00, taxRate: 1800, ...over }).returning({ id: schema.part.id });
    if (toMilli(onHand) > 0) await move(p!.id, onHand);
    return p!.id;
  }
  /** A job card at Main holding (or waiting for) this much of a part. */
  async function cardFor(partId: string, quantity: string) {
    const n = ++seq;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `RJ14SC${n}`, registrationKey: `RJ14SC${stamp}${n}`, qrToken: `sc-${stamp}-${n}` })
      .returning({ id: schema.vehicle.id });
    const j = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId: mainId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 1000 }));
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, { jobId: j.id, source: "manual", tasks: [], lines: [{ kind: "part", partId, description: "Part", quantity, unitPrice: 100_00, taxRate: 1800 }] }),
    );
    return { ...wo, jobId: j.id };
  }
  const line = async (woId: string) => {
    const [l] = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId));
    const [w] = await db.select({ status: schema.workOrder.status }).from(schema.workOrder).where(eq(schema.workOrder.id, woId));
    return { reserved: Number(l!.reservedQuantity), availability: l!.availability, status: w!.status };
  };
  const start = (over: Partial<Parameters<typeof startStockCount>[2]> = {}) => db.transaction((tx) => startStockCount(tx, ctx, { branchId: mainId, ...over }));
  const enter = (id: string, partId: string, counted: string) => db.transaction((tx) => enterCount(tx, ctx, id, { partId, counted }));
  const submit = (id: string) => db.transaction((tx) => submitStockCount(tx, ctx, id));
  /** Submit as someone who can approve, which an opening count needs. */
  const signOff = (id: string) => db.transaction((tx) => submitStockCount(tx, ctx, id, true));
  const approve = (id: string) => db.transaction((tx) => approveStockCount(tx, ctx, id));
  const corrections = (countId: string) => db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.refType, "stock_count"), eq(schema.stockMovement.refId, countId)));
  const statusOf = async (id: string) => (await db.select({ s: schema.stockCount.status }).from(schema.stockCount).where(eq(schema.stockCount.id, id)))[0]!.s;

  beforeAll(async () => {
    await db.insert(schema.user).values([userId, watcherId].map((id) => ({ id, name: id, email: `${id}@example.test` })));
    const garages = await db
      .insert(schema.garage)
      .values([
        { code: `SC${stamp}`, name: "Count Garage", status: "active" },
        { code: `SO${stamp}`, name: "Other Garage", status: "active" },
      ])
      .returning({ id: schema.garage.id });
    [garageId, otherGarageId] = garages.map((g) => g.id) as [string, string];
    const branches = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "MAIN", name: "Main", isPrimary: true },
        { garageId, code: "SHOP", name: "Shop" },
      ])
      .returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-1", name: "Asha Mehta", phone: "+919820125599" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    // Someone who gets stock notifications.
    const [p] = await db.insert(schema.plan).values({ code: `sc-${stamp}`, name: "Count Plan", priceMonthly: 0, priceYearly: 0 }).returning({ id: schema.plan.id });
    await db.insert(schema.planModule).values(["inventory", "job_sheets"].map((moduleKey) => ({ planId: p!.id, moduleKey })));
    await db.insert(schema.garageSubscription).values({ garageId, planId: p!.id, status: "active", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 864e5) });
    const [r] = await db.insert(schema.role).values({ garageId, key: "store", name: "Store", permissions: { inventory: ["view"] } }).returning({ id: schema.role.id });
    await db.insert(schema.staff).values({ garageId, userId: watcherId, roleId: r!.id, name: "Watcher", employeeCode: "EMP-1", status: "active" });
    ctx = {
      user: { id: userId, name: "Owner", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Count Garage", code: `SC${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })),
    };
  });

  beforeEach(async () => {
    await track(true);
    await db.update(schema.stockCount).set({ status: "cancelled" }).where(and(eq(schema.stockCount.garageId, garageId), inArray(schema.stockCount.status, ["counting", "submitted"])));
  });

  afterAll(async () => {
    await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
    await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
    await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
    await db.delete(schema.garage).where(inArray(schema.garage.id, [garageId, otherGarageId]));
    await db.delete(schema.plan).where(eq(schema.plan.code, `sc-${stamp}`));
    await db.delete(schema.user).where(inArray(schema.user.id, [userId, watcherId]));
    await pool.end();
  });

  it("corrects stock by the difference, so sales and receipts after counting stay", async () => {
    const [lost, found, same, untouched] = [await newPart("10"), await newPart("4"), await newPart("6"), await newPart("9")];
    const c = await start();
    expect(c).toMatchObject({ kind: "full", number: expect.stringMatching(/^SC-\d{4}$/) });
    expect(await enter(c.id, lost, "8")).toEqual({ onHand: "10", difference: "-2" });
    expect(await enter(c.id, found, "5.5")).toEqual({ onHand: "4", difference: "1.5" });
    await enter(c.id, same, "6");
    await move(lost, "-3"); // sold after it was counted
    await move(found, "2"); // received after it was counted
    await submit(c.id);
    expect(await approve(c.id)).toMatchObject({ more: 1, fewer: 1, shortCards: [], filled: 0 });
    expect((await level(lost)).onHand).toBe(5); // 8 on the shelf, 3 sold since
    expect((await level(found)).onHand).toBe(7.5);
    expect((await level(same)).onHand).toBe(6);
    expect((await level(untouched)).onHand).toBe(9); // never entered
    const rows = await corrections(c.id);
    expect(rows.map((r) => [r.reason, r.note, Number(r.quantity)]).sort()).toEqual([["correction", c.number, -2], ["correction", c.number, 1.5]].sort());
  });

  it("keeps ledger and stock equal over random moves around a count", async () => {
    // A fixed generator, so a failure can be repeated.
    let s = 7;
    const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n;
    for (let round = 0; round < 6; round++) {
      const start0 = 20 + rnd(30);
      const partId = await newPart(String(start0));
      const c = await start();
      let now = start0;
      const step = async () => {
        const q = rnd(2) ? 1 + rnd(4) : -(1 + rnd(3));
        await move(partId, String(q));
        now += q;
      };
      await step();
      const counted = Math.max(now - rnd(5) + rnd(3), 0);
      await enter(c.id, partId, String(counted));
      const atCount = now;
      await step();
      await step();
      await submit(c.id);
      await approve(c.id);
      expect((await level(partId)).onHand, `round ${round}`).toBe(counted + (now - atCount));
      const ledger = await db.select({ q: schema.stockMovement.quantity }).from(schema.stockMovement).where(eq(schema.stockMovement.partId, partId));
      expect(fromMilli(ledger.reduce((t, r) => t + toMilli(r.q), 0))).toBe(String((await level(partId)).onHand));
    }
  });

  it("puts the newest job cards back to waiting when the shelf holds fewer than they reserve", async () => {
    const partId = await newPart("6");
    const oldest = await cardFor(partId, "2");
    const middle = await cardFor(partId, "2");
    const newest = await cardFor(partId, "2");
    expect(await level(partId)).toEqual({ onHand: 6, reserved: 6 });
    const c = await start();
    await enter(c.id, partId, "3");
    await submit(c.id);
    const r = await approve(c.id);
    expect(r.shortCards).toEqual([middle.number, newest.number].sort());
    expect(await level(partId)).toEqual({ onHand: 3, reserved: 3 });
    expect(await line(oldest.id)).toMatchObject({ reserved: 2, availability: "reserved", status: "received" });
    expect(await line(middle.id)).toMatchObject({ reserved: 1, availability: "pending", status: "awaiting_parts" });
    expect(await line(newest.id)).toMatchObject({ reserved: 0, availability: "pending", status: "awaiting_parts" });
    const events = await db.select({ m: schema.jobEvent.message }).from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, newest.jobId), eq(schema.jobEvent.type, "part_pending")));
    expect(events[0]!.m).toContain(c.number);
  });

  it("gives stock it finds to the job cards waiting for it, oldest first", async () => {
    const partId = await newPart("0");
    const first = await cardFor(partId, "2");
    const second = await cardFor(partId, "2");
    const c = await start();
    await enter(c.id, partId, "3");
    await submit(c.id);
    expect(await approve(c.id)).toMatchObject({ more: 1, filled: 1 });
    expect(await line(first.id)).toMatchObject({ reserved: 2, availability: "reserved", status: "received" });
    expect(await line(second.id)).toMatchObject({ reserved: 1, availability: "pending" });
    expect(await level(partId)).toEqual({ onHand: 3, reserved: 3 });
  });

  it("changes nothing when more left the store than the count found", async () => {
    const [wrong, right] = [await newPart("10"), await newPart("5")];
    const c = await start();
    await enter(c.id, wrong, "2");
    await enter(c.id, right, "4");
    await move(wrong, "-6");
    await submit(c.id);
    await expect(approve(c.id)).rejects.toThrow(/More has left the store.*Part \d+.*count them again/);
    expect((await level(wrong)).onHand).toBe(4);
    expect((await level(right)).onHand).toBe(5); // all or nothing
    expect(await statusOf(c.id)).toBe("submitted");
    await db.transaction((tx) => sendBackStockCount(tx, ctx, c.id, "Recount Part 1"));
    expect(await enter(c.id, wrong, "3")).toEqual({ onHand: "4", difference: "-1" }); // a fresh figure
    await submit(c.id);
    await approve(c.id);
    expect((await level(wrong)).onHand).toBe(3);
  });

  it("approves once, even when two people press it together", async () => {
    const partId = await newPart("10");
    const c = await start();
    await enter(c.id, partId, "7");
    await submit(c.id);
    const results = await Promise.allSettled([approve(c.id), approve(c.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await level(partId)).onHand).toBe(7);
    expect(await corrections(c.id)).toHaveLength(1);
    await expect(approve(c.id)).rejects.toThrow(/already approved/);
  });

  it("lets several people enter at once, and keeps the last figure for a part", async () => {
    const parts = await Promise.all([newPart("1"), newPart("2"), newPart("3")]);
    const c = await start();
    await Promise.all(parts.map((p) => enter(c.id, p, "4")));
    await enter(c.id, parts[0]!, "9");
    await db.transaction((tx) => removeCountLine(tx, ctx, c.id, parts[1]!));
    const lines = await db.select().from(schema.stockCountLine).where(eq(schema.stockCountLine.countId, c.id));
    expect(lines.map((l) => [l.partId, Number(l.counted), l.countedBy]).sort()).toEqual([[parts[0], 9, userId], [parts[2], 4, userId]].sort());
  });

  it("allows one open count per branch, and refuses steps out of order", async () => {
    const partId = await newPart("1");
    const c = await start();
    await expect(start()).rejects.toThrow(new RegExp(`${c.number} is still open at Main`));
    await expect(start({ branchId: shopId })).resolves.toBeTruthy();
    await expect(submit(c.id)).rejects.toThrow(/at least one part/);
    await enter(c.id, partId, "1");
    await expect(approve(c.id)).rejects.toThrow(/still being counted/);
    await submit(c.id);
    await expect(enter(c.id, partId, "2")).rejects.toThrow(/waiting for approval/);
    await expect(db.transaction((tx) => sendBackStockCount(tx, ctx, c.id, " "))).rejects.toThrow(/what to count again/);
    await db.transaction((tx) => cancelStockCount(tx, ctx, c.id));
    await expect(approve(c.id)).rejects.toThrow(/cancelled/);
    await expect(start()).resolves.toBeTruthy();
  });

  it("limits a partial count to its categories, and refuses bad quantities", async () => {
    const [filter, oil] = [await newPart("3"), await newPart("3", { category: "Oils" })];
    const c = await start({ categories: ["Oils", " Oils "] });
    expect(c.kind).toBe("partial");
    await expect(enter(c.id, filter, "3")).rejects.toThrow(/isn't in the categories/);
    await expect(enter(c.id, oil, "-1")).rejects.toThrow(/below zero/);
    await expect(enter(c.id, oil, "abc")).rejects.toThrow(/as a number/);
    await expect(enter(c.id, oil, "2.5")).resolves.toMatchObject({ difference: "-0.5" });
  });

  it("stays inside the garage, the person's branches and branches that keep stock", async () => {
    const partId = await newPart("5");
    const c = await start();
    const [foreign] = await db.insert(schema.part).values({ garageId: otherGarageId, partNumber: "X", name: "Foreign", sellingPrice: 1, taxRate: 0 }).returning({ id: schema.part.id });
    await expect(enter(c.id, foreign!.id, "1")).rejects.toThrow(/no longer in the catalogue/);
    const outsider: CountActor = { ...ctx, garage: { ...ctx.garage, id: otherGarageId } };
    await expect(db.transaction((tx) => enterCount(tx, outsider, c.id, { partId, counted: "1" }))).rejects.toThrow(/no longer exists/);
    const shopOnly: CountActor = { ...ctx, branches: ctx.branches!.filter((b) => b.id === shopId) };
    await expect(db.transaction((tx) => cancelStockCount(tx, shopOnly, c.id))).rejects.toThrow(/no longer exists/);
    const noStock: CountActor = { ...ctx, branches: ctx.branches!.map((b) => ({ ...b, products: ["garage"] })) };
    await expect(db.transaction((tx) => startStockCount(tx, noStock, { branchId: shopId }))).rejects.toThrow(/keeps stock/);
  });

  it("only prepares an opening count while the garage doesn't count stock", async () => {
    const partId = await newPart("5");
    await track(false);
    await expect(start({ categories: ["Filters"] })).rejects.toThrow(/covers every part/);
    const c = await start();
    expect(c.kind).toBe("opening");
    expect(await enter(c.id, partId, "8")).toEqual({ onHand: "0", difference: "8" }); // the old figure isn't trusted
    await expect(submit(c.id)).rejects.toThrow(/Garage Admin submits/);
    await signOff(c.id);
    await expect(approve(c.id)).rejects.toThrow(/when CarVolf turns on Track Inventory/);
  });

  describe("turning on Track Inventory", () => {
    const switchTo = (on: boolean) => db.transaction((tx) => applyStockTracking(tx, { garageId, userId }, on));
    const ledger = async (partId: string) => {
      const rows = await db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.partId, partId), eq(schema.stockMovement.branchId, mainId)));
      return { rows, sum: rows.reduce((n, r) => n + toMilli(r.quantity), 0) / 1000 };
    };

    it("sets stock from the count, zeroes what nobody counted, and keeps the ledger adding up", async () => {
      const up = await newPart("5", { purchasePrice: 70_00 });
      const down = await newPart("9");
      const stale = await newPart("4"); // from an earlier period, not on the shelf any more
      const none = await newPart("0");
      await switchTo(false);
      const fresh = await newPart("0"); // no stock row at all
      const c = await start();
      for (const [id, n] of [[up, "8"], [down, "2.5"], [none, "0"], [fresh, "3"]] as const) await enter(c.id, id, n);
      expect(await level(up)).toEqual({ onHand: 5, reserved: 0 }); // nothing changes until the switch
      await signOff(c.id);
      const r = await switchTo(true);
      expect(r).toMatchObject({ changed: true, opening: [{ number: c.number, branchName: "Main", parts: 4 }] });
      for (const [id, n] of [[up, 8], [down, 2.5], [stale, 0], [none, 0], [fresh, 3]] as const) {
        expect(await level(id)).toEqual({ onHand: n, reserved: 0 });
        expect((await ledger(id)).sum).toBe(n);
      }
      const moves = await corrections(c.id);
      expect(moves.find((m) => m.partId === up)).toMatchObject({ reason: "opening", unitCost: 70_00, note: c.number });
      expect(moves.find((m) => m.partId === down)).toMatchObject({ reason: "correction" });
      expect(moves.some((m) => m.partId === none)).toBe(false);
      expect(await statusOf(c.id)).toBe("approved");
      // Again: already on, nothing applied twice.
      expect(await switchTo(true)).toMatchObject({ changed: false, opening: [] });
      expect(await level(up)).toEqual({ onHand: 8, reserved: 0 });
      // From here a normal count works.
      expect((await start()).kind).toBe("full");
    });

    it("leaves no job card waiting for a part that is on the shelf, and gives a short part to the oldest", async () => {
      const plenty = await newPart("0");
      const scarce = await newPart("0");
      await switchTo(false);
      const cards = [await cardFor(plenty, "2"), await cardFor(plenty, "3"), await cardFor(scarce, "2"), await cardFor(scarce, "2")];
      const c = await start();
      await enter(c.id, plenty, "5");
      await enter(c.id, scarce, "3");
      await signOff(c.id);
      await switchTo(true);
      expect(await Promise.all(cards.map((w) => line(w.id)))).toMatchObject([
        { reserved: 2, availability: "reserved" },
        { reserved: 3, availability: "reserved" },
        { reserved: 2, availability: "reserved" },
        { reserved: 1, availability: "pending" },
      ]);
      expect(await level(plenty)).toEqual({ onHand: 5, reserved: 5 });
      expect(await level(scarce)).toEqual({ onHand: 3, reserved: 3 });
    });

    it("refuses while a count is being entered, and changes nothing", async () => {
      const partId = await newPart("5");
      await switchTo(false);
      const c = await start();
      await enter(c.id, partId, "8");
      await expect(switchTo(true)).rejects.toThrow(new RegExp(`${c.number} at Main is still being counted`));
      expect((await db.select().from(schema.garageSetting).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "inventory"))))[0]!.value).toEqual({ trackQuantity: false });
      expect(await level(partId)).toEqual({ onHand: 5, reserved: 0 });
      await db.transaction((tx) => cancelStockCount(tx, ctx, c.id));
      // No count: as before, stock carries on from what was last recorded.
      expect(await switchTo(true)).toMatchObject({ changed: true, opening: [] });
      expect(await level(partId)).toEqual({ onHand: 5, reserved: 0 });
    });

    it("touches only the counted branch", async () => {
      const partId = await newPart("5");
      await db.transaction((tx) => adjustStock(tx, scope(partId, shopId), { quantity: "6", reason: "purchase_receipt" }));
      await switchTo(false);
      const c = await start();
      await enter(c.id, partId, "1");
      await signOff(c.id);
      await switchTo(true);
      expect(await level(partId)).toEqual({ onHand: 1, reserved: 0 });
      expect((await db.transaction((tx) => readLevel(tx, scope(partId, shopId)))).onHand).toBe("6");
    });

    it("never strands a count started while the switch is flipped", async () => {
      await switchTo(false);
      const [, started] = await Promise.allSettled([switchTo(true), start()]);
      expect(started.status).toBe("fulfilled");
      const { kind } = (started as PromiseFulfilledResult<Awaited<ReturnType<typeof start>>>).value;
      const [s] = await db.select().from(schema.garageSetting).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "inventory")));
      expect((s!.value as { trackQuantity: boolean }).trackQuantity).toBe(kind === "full");
      if (kind === "opening") {
        // The count won, so the switch was refused. Turn tracking on properly for the tests after this one.
        await db.transaction((tx) => cancelStockCount(tx, ctx, (started as PromiseFulfilledResult<Awaited<ReturnType<typeof start>>>).value.id));
        await switchTo(true);
      }
    });

    it("tells the console what is ready, and logs what was applied", async () => {
      const partId = await newPart("0");
      await switchTo(false);
      const c = await start();
      const console_ = { user: { id: userId, name: "Neha CarVolf", email: "neha@example.test" }, platform: { role: "super_admin", areas: ["features"] } } as unknown as PlatformActor;
      const flip = () => db.transaction((tx) => setGarageStockTracking(tx, console_, { garageId, trackQuantity: true, reason: "Owner wants stock counted" }));
      await expect(flip()).rejects.toThrow(FeatureError);
      await enter(c.id, partId, "4");
      await signOff(c.id);
      const live = await db.$count(schema.part, eq(schema.part.garageId, garageId));
      expect(await openingCounts(db, garageId)).toMatchObject([{ number: c.number, status: "submitted", counted: 1, left: live - 1, branchName: "Main" }]);
      expect(await garageFeatures(garageId, db)).toMatchObject({ trackQuantity: false, opening: [{ number: c.number }] });
      await db.delete(schema.notification).where(eq(schema.notification.garageId, garageId));
      expect(await flip()).toMatchObject({ changed: true, opening: [{ number: c.number }] });
      const [log] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_setting")));
      expect(log!.summary).toContain(`; stock at Main set from ${c.number} (1 part)`);
      const sent = await db.select().from(schema.notification).where(and(eq(schema.notification.garageId, garageId), eq(schema.notification.entityId, c.id)));
      expect(sent.map((n) => [n.userId, n.title])).toEqual([[watcherId, "Track Inventory is on"]]);
      expect(await openingCounts(db, garageId)).toEqual([]);
    });
  });

  it("sends one notification for the whole count, not one per part", async () => {
    const parts = await Promise.all([newPart("5", { reorderLevel: "3" }), newPart("5", { reorderLevel: "3" }), newPart("5", { reorderLevel: "3" })]);
    const c = await start();
    for (const p of parts) await enter(c.id, p, "1"); // each drops below its reorder level
    await submit(c.id);
    await db.delete(schema.notification).where(eq(schema.notification.garageId, garageId));
    await approve(c.id);
    const sent = await db.select().from(schema.notification).where(eq(schema.notification.garageId, garageId));
    expect(sent.map((n) => [n.userId, n.type, n.title])).toEqual([[watcherId, "stock_updated", `Stock count ${c.number} approved`]]);
  });

  describe("screens", () => {
    beforeEach(() => {
      session.rights = ["view", "create", "edit"];
      session.ctx = { ...ctx, branch: { id: mainId, name: "Main", code: "MAIN" }, access: { modules: ["inventory"], permissions: { inventory: ["view"] } } };
    });
    const load = async (id: string) => {
      const q = await import("@bms-carvolf/core/features/inventory/stock-counts/queries");
      const data = (await q.getStockCount(id))!;
      const page = { page: 1, size: 50, sort: undefined };
      return { ...data, lines: (view: "left" | "counted" | "differences" | null, search?: string) => q.countLines(data.count, { ...page, q: search }, view), impact: () => q.countImpact(data.count) };
    };

    it("warns before replacing someone else's figure, then lets it through", async () => {
      const { enterCountAction, clearCountAction } = await import("@bms-carvolf/core/features/inventory/stock-counts/actions");
      const partId = await newPart("5");
      const c = await start();
      await enter(c.id, partId, "4"); // by the owner
      session.ctx = { ...(session.ctx as object), user: { id: watcherId, name: "Watcher", email: "w@example.test" } };
      const first = await enterCountAction(c.id, { partId, counted: "3", seen: null });
      expect(first).toMatchObject({ ok: true, data: { other: { counted: "4", by: userId } } });
      const again = await enterCountAction(c.id, { partId, counted: "3.50", seen: "4" });
      expect(again).toMatchObject({ ok: true, data: { counted: "3.5", onHand: "5", difference: "-1.5" } });
      expect(await enterCountAction(c.id, { partId, counted: "2", seen: "3.5" })).toMatchObject({ ok: true, data: { counted: "2" } });
      expect(await enterCountAction(c.id, { partId, counted: "-2", seen: "2" })).toMatchObject({ ok: false, message: expect.stringMatching(/Enter a quantity/) });
      expect(await clearCountAction(c.id, partId)).toMatchObject({ ok: true });
      expect((await load(c.id)).totals.counted).toBe(0);
      // Changing or clearing one's own figure isn't logged; changing or clearing someone else's is.
      await enter(c.id, partId, "4");
      expect(await clearCountAction(c.id, partId)).toMatchObject({ ok: true });
      const logged = await db.select({ summary: schema.activityLog.summary, by: schema.activityLog.actorId }).from(schema.activityLog).where(and(eq(schema.activityLog.entityId, c.id), eq(schema.activityLog.action, "update")));
      expect(logged).toHaveLength(2);
      expect(logged.map((l) => l.by)).toEqual([watcherId, watcherId]);
      expect(logged.map((l) => l.summary).sort()).toEqual([expect.stringMatching(/^Cleared .*: 4$/), expect.stringMatching(/^Replaced .*: 4 to 3\.5$/)]);
    });

    it("needs the settings right to approve or send back, and edit to count", async () => {
      const a = await import("@bms-carvolf/core/features/inventory/stock-counts/actions");
      const partId = await newPart("5");
      const c = await start();
      await enter(c.id, partId, "4");
      expect(await a.submitCountAction(c.id)).toMatchObject({ ok: true });
      expect(await a.approveCountAction(c.id)).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
      expect(await a.sendBackCountAction(c.id, { reason: "Check again" })).toMatchObject({ ok: false });
      expect((await level(partId)).onHand).toBe(5);
      session.rights = ["view"];
      expect(await a.startCountAction({ scope: "all", categories: [] })).toMatchObject({ ok: false });
      expect(await a.enterCountAction(c.id, { partId, counted: "1", seen: null })).toMatchObject({ ok: false });
      expect(await a.cancelCountAction(c.id)).toMatchObject({ ok: false });
      session.rights = ["view", "edit", "settings"];
      expect(await a.approveCountAction(c.id)).toMatchObject({ ok: true, message: `${c.number} approved. 1 part corrected.` });
      expect((await level(partId)).onHand).toBe(4);
    });

    it("lists what is left and what differs, and previews exactly what approving does", async () => {
      const held = await newPart("4", { purchasePrice: 50_00 });
      const plain = await newPart("9", { purchasePrice: 10_00 });
      const same = await newPart("2");
      const older = await cardFor(held, "2");
      const newer = await cardFor(held, "2");
      const c = await start();
      await enter(c.id, held, "1");
      await enter(c.id, plain, "10");
      await enter(c.id, same, "2");
      await submit(c.id);
      const data = await load(c.id);
      expect(data.totals).toMatchObject({ counted: 3, more: 1, fewer: 1, value: -140_00 });
      const differences = await data.lines("differences");
      expect(differences.rows.map((r) => [r.partId, r.entry!.difference, r.value])).toEqual([[held, "-3", -150_00], [plain, "1", 10_00]]);
      expect((await data.lines("counted")).total).toBe(3);
      const left = await data.lines("left");
      expect(left.total).toBe(data.totals.left);
      expect(left.rows.some((r) => [held, plain, same].includes(r.partId))).toBe(false);
      const [{ number: partNumber }] = (await db.select({ number: schema.part.partNumber }).from(schema.part).where(eq(schema.part.id, plain))) as [{ number: string }];
      expect((await data.lines(null, partNumber)).rows.some((r) => r.partId === plain)).toBe(true);
      const impact = await data.impact();
      expect(impact.recount).toEqual([]);
      const r = await approve(c.id);
      expect(impact.cards.map((x) => x.number).sort()).toEqual(r.shortCards);
      expect(r.shortCards).toEqual([older.number, newer.number].sort());
    });

    it("flags parts to count again before anyone approves, and hides other branches' counts", async () => {
      const partId = await newPart("5");
      const c = await start();
      await enter(c.id, partId, "1");
      await move(partId, "-3");
      await submit(c.id);
      expect((await (await load(c.id)).impact()).recount).toHaveLength(1);
      const { getStockCount, listStockCounts } = await import("@bms-carvolf/core/features/inventory/stock-counts/queries");
      const list = await listStockCounts({ page: 1, size: 50, sort: undefined }, {});
      expect(list.open).toMatchObject({ number: c.number });
      expect(list.rows.find((x) => x.id === c.id)).toMatchObject({ counted: 1, differences: 1, status: "submitted" });
      session.ctx = { ...(session.ctx as object), branch: { id: shopId }, branches: ctx.branches!.filter((b) => b.id === shopId) };
      expect(await getStockCount(c.id)).toBeNull();
      expect((await listStockCounts({ page: 1, size: 50, sort: undefined }, {})).rows.some((x) => x.id === c.id)).toBe(false);
    });

    it("starts an opening count where stock isn't counted, submitted by an approver", async () => {
      const { startCountAction, submitCountAction } = await import("@bms-carvolf/core/features/inventory/stock-counts/actions");
      await track(false);
      const partId = await newPart("0");
      expect(await startCountAction({ scope: "categories", categories: ["Filters"] })).toMatchObject({ ok: false, message: expect.stringMatching(/covers every part/) });
      const r = await startCountAction({ scope: "all", categories: [] });
      if (!r.ok) throw new Error(r.message);
      await enter(r.data.id, partId, "2");
      expect(await submitCountAction(r.data.id)).toMatchObject({ ok: false, message: expect.stringMatching(/Garage Admin submits/) });
      session.rights.push("settings");
      expect(await submitCountAction(r.data.id)).toMatchObject({ ok: true, message: expect.stringMatching(/CarVolf/) });
    });
  });
});
