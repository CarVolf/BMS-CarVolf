import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { partToInput } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { createPurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { checkInVehicle } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { issueDraftInvoice, saveInvoiceDraft } from "@bms-carvolf/core/features/invoices/drafts";
import { completeWork, forceCompleteWork, startWorkOrder } from "@bms-carvolf/core/features/job-sheets/workflow";

/* Batches as the screens use them, with the lock open: receive, choose, approve, fit, and be warned. */
const lock = vi.hoisted(() => ({ on: true }));
vi.mock("@bms-carvolf/config/inventory", () => ({
  STOCK_COST_ENABLED: false,
  get BATCHES_ENABLED() {
    return lock.on;
  },
}));
const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right = "view") => {
    const c = auth.ctx as { access: { permissions: Record<string, string[]> } };
    if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
    return c;
  };
  return { ForbiddenError, assertCan: check, requireModule: check };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("batches on the screens (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `bs-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let supplierId = "";
  let stateId = "";
  let seq = 0;
  type Ctx = Parameters<typeof completeWork>[1];
  let ctx: Ctx;
  const day = (n: number) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

  const FULL = ["view", "create", "edit", "delete", "export", "settings"];
  /** Someone who can edit both, and approve for Inventory only when asked. */
  const as = (inventory: string[], jobs = ["view", "create", "edit"]) => (auth.ctx = { ...ctx, branch: { id: branchId, name: "Main", code: "MAIN" }, products: ["garage", "inventory"], access: { modules: ["inventory", "job_sheets"], permissions: { inventory, job_sheets: jobs } } });

  async function newPart(trackBatches = true) {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `BS-${++seq}`, name: `Coating ${seq}`, unit: "can", sellingPrice: 100_00, taxRate: 1800, isUniversal: true, trackBatches }).returning({ id: schema.part.id });
    return p!.id;
  }
  const partIn = async (partId: string, quantity: string, batchNo = "", expiresOn = "") => {
    const { recordPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/actions");
    const r = await recordPartIn({ supplierId: "", billNo: "", note: "", lines: [{ partId, quantity, unitCost: "50", batchNo, expiresOn }] });
    if (!r.ok) throw new Error(JSON.stringify(r));
  };
  const page = async (partId: string) => (await (await import("@bms-carvolf/core/features/inventory/parts/queries")).getPart(partId))!;
  const shown = async (partId: string) => (await page(partId)).batches?.map((b) => [b.batchNo, b.onHand, b.expired ? "expired" : b.soon ? "soon" : ""]);
  async function card(partId: string, quantity: string, start = true) {
    const n = ++seq;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `RJ14BS${n}`, registrationKey: `RJ14BS${stamp}${n}`, qrToken: `bs-${stamp}-${n}` }).returning({ id: schema.vehicle.id });
    const j = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 1000 }));
    const wo = await db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: j.id, source: "manual", tasks: [], lines: [{ kind: "part", partId, description: "Ceramic coating", quantity, unitPrice: 100_00, taxRate: 1800 }] }));
    if (start) await db.transaction((tx) => startWorkOrder(tx, ctx, wo.id));
    const [line] = await db.select({ id: schema.workOrderLine.id }).from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo.id));
    return { id: wo.id, jobId: j.id, lineId: line!.id };
  }
  const line = async (woId: string) => (await (await import("@bms-carvolf/core/features/job-sheets/queries")).getJobSheet(woId))!.lines[0]!;
  const finish = (woId: string) => db.transaction((tx) => completeWork(tx, ctx, woId, { qc: true }));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `BS${stamp}`, name: "Coating Studio", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true }).returning({ id: schema.branch.id });
    branchId = b!.id;
    const [s] = await db.insert(schema.supplier).values({ garageId, name: "Paint House", isDefault: true }).returning({ id: schema.supplier.id });
    supplierId = s!.id;
    await db.insert(schema.state).values({ name: "Rajasthan", code: "RJ", gstCode: "08" }).onConflictDoNothing();
    const [st] = await db.select({ id: schema.state.id }).from(schema.state).where(eq(schema.state.gstCode, "08"));
    stateId = st!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-1", name: "Asha Mehta", phone: "+919820125566" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Coating Studio", code: `BS${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: [{ id: branchId, name: "Main", code: "MAIN", isPrimary: true, products: ["garage", "inventory"] }],
    } as unknown as Ctx;
  });
  beforeEach(() => {
    lock.on = true;
    as(FULL);
  });
  afterAll(async () => {
    if (garageId) {
      for (const t of [schema.purchaseOrder, schema.stockMovement, schema.invoice, schema.workOrder, schema.job, schema.vehicle, schema.customer] as const) await db.delete(t).where(eq(t.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("turns batches on from the part form, keeping the stock, and off again", async () => {
    const { updatePart } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    const partId = await newPart(false);
    await partIn(partId, "4", "IGNORED");
    expect((await page(partId)).batches).toBeNull();
    const save = async (trackBatches: boolean | undefined) => {
      const p = (await page(partId)).part;
      return updatePart(partId, { ...partToInput(p, [], null), sellingPrice: "100", trackBatches });
    };
    expect(await save(true)).toMatchObject({ ok: true });
    expect(await shown(partId)).toEqual([[null, "4", ""]]);
    // An app that doesn't know about batches leaves the setting alone.
    expect(await save(undefined)).toMatchObject({ ok: true });
    expect((await page(partId)).part.trackBatches).toBe(true);
    const [log] = await db.select({ summary: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.entityId, partId), eq(schema.activityLog.action, "update"))).orderBy(schema.activityLog.createdAt).limit(1);
    expect(log!.summary).toMatch(/started keeping batches/);
    expect(await save(false)).toMatchObject({ ok: true });
    expect((await page(partId)).batches).toBeNull();
  });

  it("records batch and expiry on Part In and on an order, tidying the number", async () => {
    const partId = await newPart();
    await partIn(partId, "2", " b  12 ", day(90));
    await partIn(partId, "1", "B 12", day(90));
    const { receiveItems } = await import("@bms-carvolf/core/features/inventory/purchase-orders/actions");
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId, branchId, lines: [{ partId, quantity: "5", unitCost: 60_00 }] }, "pending"));
    const [l] = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
    expect(await receiveItems(po.id, { lines: [{ lineId: l!.id, quantity: "5", unitCost: "", batchNo: "C7", expiresOn: "not a date" }] })).toMatchObject({ ok: false });
    expect(await receiveItems(po.id, { lines: [{ lineId: l!.id, quantity: "5", unitCost: "", batchNo: "C7", expiresOn: day(10) }] })).toMatchObject({ ok: true });
    expect(await shown(partId)).toEqual([["C7", "5", "soon"], ["B 12", "3", ""]]);
  });

  it("splits stock into batches only when they add up", async () => {
    const { setBatchesAction } = await import("@bms-carvolf/core/features/inventory/batches/actions");
    const partId = await newPart();
    await partIn(partId, "6");
    const set = (...lines: [string, string, string][]) => setBatchesAction(partId, { lines: lines.map(([batchNo, expiresOn, quantity]) => ({ batchNo, expiresOn, quantity })) });
    expect(await set(["A1", day(50), "2"], ["", "", "3"])).toMatchObject({ ok: false, message: "The batches add up to 5 cans, and stock is 6 cans." });
    expect(await set(["A1", "", "3"], ["a1", "", "3"])).toMatchObject({ ok: false, fieldErrors: { "lines.1.batchNo": [expect.stringMatching(/already listed/)] } });
    expect(await set(["A1", day(50), "2"], ["", "", "4"])).toMatchObject({ ok: true });
    expect(await shown(partId)).toEqual([["A1", "2", ""], [null, "4", ""]]);
    expect(await set(["A1", day(50), "5"], ["A2", "", "1"])).toMatchObject({ ok: true });
    expect(await shown(partId)).toEqual([["A1", "5", ""], ["A2", "1", ""]]);
    as(["view"]);
    expect(await set(["A1", "", "6"])).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    as(FULL);
    expect(await setBatchesAction(await newPart(false), { lines: [{ batchNo: "A", expiresOn: "", quantity: "1" }] })).toMatchObject({ ok: false, message: expect.stringMatching(/doesn't keep batches/) });
  });

  it("fits from the batch chosen on the job card, tops up from the next, and shows what was used", async () => {
    const { chooseBatch } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const partId = await newPart();
    await partIn(partId, "3", "EARLY", day(40));
    await partIn(partId, "2", "LATE", day(400));
    const wo = await card(partId, "3");
    const before = await line(wo.id);
    expect(before.batches!.inStock.map((b) => b.batchNo)).toEqual(["EARLY", "LATE"]);
    const late = before.batches!.inStock[1]!.id;
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: late, expiredReason: "" })).toMatchObject({ ok: true });
    await finish(wo.id);
    expect((await line(wo.id)).batches!.used).toEqual([{ batchNo: "EARLY", expiresOn: day(40), quantity: "1" }, { batchNo: "LATE", expiresOn: day(400), quantity: "2" }]);
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: null })).toMatchObject({ ok: false });
  });

  it("stops at Work Complete when only expired stock is left, until someone with the right approves it", async () => {
    const { chooseBatch } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const partId = await newPart();
    await partIn(partId, "2", "OLD", day(-3));
    const wo = await card(partId, "1");
    await expect(finish(wo.id)).rejects.toThrow(/only expired stock is left \(2 cans\)\. Someone with the Inventory settings right can allow it/);
    const old = (await line(wo.id)).batches!.inStock[0]!.id;
    as(["view", "edit"]);
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: old })).toMatchObject({ ok: false, message: expect.stringMatching(/has expired/) });
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: old, expiredReason: "Looks fine" })).toMatchObject({ ok: false, message: expect.stringMatching(/Inventory settings right/) });
    as(FULL);
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: old, expiredReason: "Tested on a panel" })).toMatchObject({ ok: true });
    await finish(wo.id);
    expect((await line(wo.id)).batches!.used).toMatchObject([{ batchNo: "OLD", quantity: "1" }]);
    const [event] = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, wo.jobId), eq(schema.jobEvent.type, "expired_allowed")));
    expect(JSON.stringify(event)).toContain("Tested on a panel");
  });

  it("won't take another part's batch", async () => {
    const { chooseBatch } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const [mine, other] = [await newPart(), await newPart()];
    await partIn(mine, "1", "M", day(40));
    await partIn(other, "1", "O", day(40));
    const wo = await card(mine, "1");
    const theirs = (await page(other)).batches![0]!.id;
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: theirs })).toMatchObject({ ok: false, message: expect.stringMatching(/isn't in stock/) });
  });

  it("uses the chosen batch when a job card is force closed", async () => {
    const { chooseBatch } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const partId = await newPart();
    await partIn(partId, "2", "EARLY", day(40));
    await partIn(partId, "2", "LATE", day(400));
    await card(partId, "2"); // holds two of the four, so the next card waits
    const wo = await card(partId, "3", false); // short of a part, so it is already awaiting parts
    const late = (await line(wo.id)).batches!.inStock.find((b) => b.batchNo === "LATE")!.id;
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: late })).toMatchObject({ ok: true });
    const access = { modules: ["job_sheets"], permissions: { job_sheets: FULL } } as never;
    await db.transaction((tx) => forceCompleteWork(tx, { ...ctx, access }, wo.id, { qc: true, reason: "Customer is waiting" }));
    expect((await line(wo.id)).batches!.used).toEqual([{ batchNo: "EARLY", expiresOn: day(40), quantity: "1" }, { batchNo: "LATE", expiresOn: day(400), quantity: "2" }]);
  });

  it("shows no batch quantities on a job card once stock isn't counted", async () => {
    const partId = await newPart();
    await partIn(partId, "2", "B", day(40));
    const wo = await card(partId, "1");
    const track = (trackQuantity: boolean) => db.update(schema.garageSetting).set({ value: { trackQuantity } }).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "inventory")));
    expect((await line(wo.id)).batches!.inStock).toHaveLength(1);
    await track(false);
    try {
      expect((await line(wo.id)).batches!.inStock).toEqual([]);
    } finally {
      await track(true);
    }
  });

  it("names the part once when a counter sale has only expired stock", async () => {
    const partId = await newPart();
    await partIn(partId, "2", "OLD", day(-3));
    const { id } = await db.transaction((tx) =>
      saveInvoiceDraft(tx, ctx, { branchId }, { customerId, vehicleId: null, placeOfSupplyStateId: stateId, withGst: true, notes: null, lines: [{ kind: "part", partId, description: "Ceramic coating", quantity: "1", unit: "can", hsnSac: "3208", unitPrice: 100_00, discount: 0, taxRate: 1800 }] } as never),
    );
    await expect(db.transaction((tx) => issueDraftInvoice(tx, ctx, id))).rejects.toThrow(/^Coating \d+: only expired stock is left \(2 cans\)\. Receive fresh stock to sell it\.$/);
  });

  it("warns about batches expiring within 30 days, and lists their parts", async () => {
    const { loadBusinessAlerts } = await import("@bms-carvolf/core/features/notifications/alerts");
    const { listParts } = await import("@bms-carvolf/core/features/inventory/parts/queries");
    await db.update(schema.stockBatch).set({ onHand: "0" }).where(eq(schema.stockBatch.garageId, garageId)); // start clean
    const alert = async () => (await loadBusinessAlerts({ garageId, branchId, access: (auth.ctx as { access: never }).access }, db)).find((a) => a.key === "expiring_stock");
    expect(await alert()).toBeUndefined();
    const [a, b, c] = [await newPart(), await newPart(), await newPart()];
    await partIn(a, "2", "A", day(30));
    await partIn(b, "1", "B", day(31));
    expect(await alert()).toMatchObject({ severity: "warning", title: "1 batch expiring within 30 days", items: [{ detail: "Batch A · 2 cans · 30 days left" }] });
    await partIn(c, "1", "C", day(-1));
    expect(await alert()).toMatchObject({ severity: "critical", title: "2 batches expiring within 30 days", body: "1 already expired." });
    const list = async () => (await listParts({ page: 1, size: 50, sort: undefined }, { stock: "expiring" })).rows.map((r) => r.id).sort();
    expect(await list()).toEqual([a, c].sort());
    lock.on = false;
    expect(await alert()).toBeUndefined();
    expect(await list()).toEqual([]);
  });

  it("shows and does nothing while locked", async () => {
    const { chooseBatch } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const { purchaseOrderFormOptions } = await import("@bms-carvolf/core/features/inventory/purchase-orders/queries");
    const { updatePart } = await import("@bms-carvolf/core/features/inventory/parts/actions");
    lock.on = false;
    const partId = await newPart();
    await partIn(partId, "2", "B1", day(-5));
    expect((await page(partId)).batches).toBeNull();
    expect((await purchaseOrderFormOptions()).parts.every((p) => !p.keepsBatches)).toBe(true);
    const wo = await card(partId, "1");
    expect((await line(wo.id)).batches).toBeNull();
    expect(await chooseBatch(wo.id, wo.lineId, { batchId: null })).toMatchObject({ ok: false });
    await finish(wo.id); // expired or not, as before
    const plain = await newPart(false);
    expect(await updatePart(plain, { ...partToInput((await page(plain)).part, [], null), sellingPrice: "100", trackBatches: true })).toMatchObject({ ok: false, message: expect.stringMatching(/aren't available yet/) });
  });
});
