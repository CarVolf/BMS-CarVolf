import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, reserveStock } from "@bms-carvolf/core/server/inventory/stock";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { reorderList } from "@bms-carvolf/core/features/inventory/reorder/service";
import { cancelTransfer, saveTransfer, sendTransfer, settleTransfer, type TransferActor } from "@bms-carvolf/core/features/inventory/transfers/service";
import type { SettleKind } from "@bms-carvolf/core/features/inventory/transfers/schemas";

const session = vi.hoisted(() => ({ ctx: null as unknown, rights: [] as string[] }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right = "view") => {
    if (module !== "inventory" || !session.rights.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
    return session.ctx;
  };
  return { ForbiddenError, requireModule: check, assertCan: check };
});
const lock = vi.hoisted(() => ({ on: false }));
vi.mock("@bms-carvolf/config/inventory", () => ({
  BATCHES_ENABLED: false,
  get STOCK_COST_ENABLED() {
    return lock.on;
  },
}));

const url = process.env.TEST_DATABASE_URL;

/* Goods between branches: nothing appears, nothing disappears, and each side does only its own part. */
describe.skipIf(!url)("branch transfers (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 5 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `st-${stamp}`;
  const watcherId = `st-w-${stamp}`;
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let customerId = "";
  /** Works at both, only at Main, only at the Shop. */
  let both: TransferActor;
  let atMain: TransferActor;
  let atShop: TransferActor;
  let seq = 0;

  const track = (on: boolean) =>
    db
      .insert(schema.garageSetting)
      .values({ garageId, key: "inventory", value: { trackQuantity: on } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity: on } } });
  async function newPart(onHand: string, over: Partial<typeof schema.part.$inferInsert> = {}, unitCost?: number) {
    const n = ++seq;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `ST-${n}`, name: `Part ${n}`, sellingPrice: 100_00, taxRate: 1800, ...over }).returning({ id: schema.part.id });
    if (Number(onHand) > 0) await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId: p!.id, userId }, { quantity: onHand, reason: "purchase_receipt", unitCost }));
    return p!.id;
  }
  const level = async (partId: string, branchId: string) => {
    const [l] = await db.select().from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, partId), eq(schema.stockLevel.branchId, branchId)));
    return { onHand: Number(l?.onHand ?? 0), reserved: Number(l?.reserved ?? 0), value: l?.value ?? null };
  };
  const at = async (partId: string) => [(await level(partId, mainId)).onHand, (await level(partId, shopId)).onHand];
  const draft = (lines: { partId: string; quantity: string }[], who = both, from = mainId, to = shopId) => db.transaction((tx) => saveTransfer(tx, who, null, { fromBranchId: from, toBranchId: to, note: undefined, lines }));
  const send = (id: string, who = both) => db.transaction((tx) => sendTransfer(tx, who, id));
  const sent = async (lines: { partId: string; quantity: string }[]) => {
    const t = await draft(lines);
    await send(t.id);
    return t;
  };
  const linesOf = (id: string) => db.select().from(schema.stockTransferLine).where(eq(schema.stockTransferLine.transferId, id)).orderBy(schema.stockTransferLine.sortOrder);
  const settle = async (id: string, kind: SettleKind, quantities: string[], who = both, reason: string | undefined = kind === "write_off" ? "Lost in the van" : undefined) => {
    const lines = await linesOf(id);
    return db.transaction((tx) => settleTransfer(tx, who, id, { kind, reason, lines: quantities.map((quantity, i) => ({ lineId: lines[i]!.id, quantity })) }));
  };
  const statusOf = async (id: string) => (await db.select({ s: schema.stockTransfer.status }).from(schema.stockTransfer).where(eq(schema.stockTransfer.id, id)))[0]!.s;

  beforeAll(async () => {
    await db.insert(schema.user).values([userId, watcherId].map((id) => ({ id, name: id, email: `${id}@example.test` })));
    const [g] = await db.insert(schema.garage).values({ code: `ST${stamp}`, name: "Transfer Garage", status: "active", gstin: "08ABCDE1234F1Z0" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-1", name: "Asha Mehta", phone: "+919820125577" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    // Someone at the Shop who gets stock notifications.
    const [p] = await db.insert(schema.plan).values({ code: `st-${stamp}`, name: "Transfer Plan", priceMonthly: 0, priceYearly: 0 }).returning({ id: schema.plan.id });
    await db.insert(schema.planModule).values(["inventory", "job_sheets"].map((moduleKey) => ({ planId: p!.id, moduleKey })));
    await db.insert(schema.garageSubscription).values({ garageId, planId: p!.id, status: "active", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 864e5) });
    const [r] = await db.insert(schema.role).values({ garageId, key: "store", name: "Store", permissions: { inventory: ["view"] } }).returning({ id: schema.role.id });
    await db.insert(schema.staff).values({ garageId, userId: watcherId, roleId: r!.id, name: "Watcher", employeeCode: "EMP-1", status: "active" });
    const list = [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })) as TransferActor["branches"];
    both = {
      user: { id: userId, name: "Owner", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Transfer Garage", code: `ST${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: list,
    };
    atMain = { ...both, branches: [list[0]!] };
    atShop = { ...both, branches: [list[1]!] };
  });
  beforeEach(async () => {
    lock.on = false;
    await track(true);
  });
  afterAll(async () => {
    if (garageId) {
      const mine = <T extends { garageId: unknown }>(t: T) => eq(t.garageId as never, garageId);
      await db.delete(schema.stockTransfer).where(mine(schema.stockTransfer));
      await db.delete(schema.purchaseOrder).where(mine(schema.purchaseOrder));
      await db.delete(schema.stockMovement).where(mine(schema.stockMovement));
      await db.delete(schema.workOrder).where(mine(schema.workOrder));
      await db.delete(schema.job).where(mine(schema.job));
      await db.delete(schema.vehicle).where(mine(schema.vehicle));
      await db.delete(schema.customer).where(mine(schema.customer));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
      await db.delete(schema.plan).where(eq(schema.plan.code, `st-${stamp}`));
    }
    await db.delete(schema.user).where(inArray(schema.user.id, [userId, watcherId]));
    await pool.end();
  });

  it("moves goods in two steps, and tells the branch they are going to", async () => {
    const a = await newPart("10");
    const t = await draft([{ partId: a, quantity: "4" }]);
    expect(await at(a)).toEqual([10, 0]); // a draft moves nothing
    await db.delete(schema.notification).where(eq(schema.notification.garageId, garageId));
    await send(t.id);
    expect(await at(a)).toEqual([6, 0]); // on the road: at neither branch
    const [n] = await db.select().from(schema.notification).where(eq(schema.notification.garageId, garageId));
    expect(n).toMatchObject({ userId: watcherId, title: `${t.number} is on its way`, entityType: "stock_transfer", entityId: t.id });
    expect(await settle(t.id, "receive", ["4"])).toMatchObject({ status: "completed", left: 0 });
    expect(await at(a)).toEqual([6, 4]);
    const moves = await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.refId, t.id));
    expect(moves.map((m) => [m.reason, m.quantity]).sort()).toEqual([["transfer_in", "4.000"], ["transfer_out", "-4.000"]]);
  });

  it("keeps a short delivery open until the sender brings it back or writes it off", async () => {
    const a = await newPart("10");
    const t = await sent([{ partId: a, quantity: "6" }]);
    expect(await settle(t.id, "receive", ["3.5"], atShop)).toMatchObject({ status: "sent", left: 1 });
    await expect(settle(t.id, "receive", ["3"], atShop)).rejects.toThrow(/Only 2.5 of/);
    expect(await settle(t.id, "bring_back", ["1"], atMain)).toMatchObject({ status: "sent" });
    expect(await settle(t.id, "write_off", ["1.5"], atMain)).toMatchObject({ status: "completed" });
    expect(await at(a)).toEqual([5, 3.5]);
    expect((await linesOf(t.id))[0]).toMatchObject({ received: "3.500", returned: "1.000", writtenOff: "1.500" });
    const [row] = await db.select().from(schema.stockTransfer).where(eq(schema.stockTransfer.id, t.id));
    expect(row!.writeOffReason).toBe("Lost in the van");
    await expect(settle(t.id, "receive", ["1"])).rejects.toThrow(/is completed/);
  });

  it("lets each branch do only its own part", async () => {
    const a = await newPart("10");
    await expect(draft([{ partId: a, quantity: "1" }], atShop)).rejects.toThrow(/one of your own branches/);
    const t = await draft([{ partId: a, quantity: "5" }], atMain);
    await expect(send(t.id, atShop)).rejects.toThrow(/one of your own branches/);
    await expect(db.transaction((tx) => cancelTransfer(tx, atShop, t.id))).rejects.toThrow(/Only the sending branch/);
    await send(t.id, atMain);
    await expect(settle(t.id, "receive", ["5"], atMain)).rejects.toThrow(/Only the receiving branch/);
    // The branch that says it didn't arrive can't write it off.
    for (const kind of ["write_off", "bring_back"] as const) await expect(settle(t.id, kind, ["5"], atShop)).rejects.toThrow(/Only the sending branch/);
    await expect(settle(t.id, "receive", ["5"], { ...both, branches: [] })).rejects.toThrow(/no longer exists/);
    await expect(db.transaction((tx) => cancelTransfer(tx, atMain, t.id))).rejects.toThrow(/already on its way/);
    await settle(t.id, "receive", ["5"], atShop);
  });

  it("won't send what is held for jobs or not there, and sends all or nothing", async () => {
    const [a, b] = [await newPart("5", { name: "Brake pads" }), await newPart("5")];
    await db.transaction((tx) => reserveStock(tx, { garageId, branchId: mainId, partId: a, userId }, "3"));
    const t = await draft([{ partId: b, quantity: "5" }, { partId: a, quantity: "3" }]);
    await expect(send(t.id)).rejects.toThrow(/Brake pads: .*reserved/);
    expect([await at(a), await at(b), await statusOf(t.id)]).toEqual([[5, 0], [5, 0], "draft"]);
  });

  it("sends and receives once, even when two people press it together", async () => {
    const a = await newPart("10");
    const t = await draft([{ partId: a, quantity: "4" }]);
    const outcome = async (xs: Promise<unknown>[]) => (await Promise.allSettled(xs)).map((r) => r.status).sort();
    expect(await outcome([send(t.id), send(t.id)])).toEqual(["fulfilled", "rejected"]);
    expect(await outcome([settle(t.id, "receive", ["4"]), settle(t.id, "receive", ["4"]), settle(t.id, "bring_back", ["4"])])).toEqual(["fulfilled", "rejected", "rejected"]);
    const [m, s] = await at(a);
    expect(m! + s!).toBe(10);
  });

  it("refuses branches with different GSTINs, when saving and again when sending", async () => {
    const a = await newPart("5");
    const t = await draft([{ partId: a, quantity: "1" }]);
    const gstin = (v: string | null) => db.update(schema.branch).set({ gstin: v }).where(eq(schema.branch.id, shopId));
    await gstin("27ABCDE1234F1Z5");
    await expect(draft([{ partId: a, quantity: "1" }])).rejects.toThrow(/different GSTINs/);
    await expect(send(t.id)).rejects.toThrow(/different GSTINs/);
    await gstin("08abcde1234f1z0"); // the garage's own, typed on the branch
    await send(t.id);
    await gstin(null);
    await settle(t.id, "receive", ["1"]);
  });

  it("needs counted stock and two branches that keep it, and still settles goods if counting is turned off", async () => {
    const a = await newPart("5");
    await expect(draft([{ partId: a, quantity: "1" }], both, mainId, mainId)).rejects.toThrow(/two different branches/);
    await db.insert(schema.branchProduct).values({ garageId, branchId: shopId, productKey: "garage" });
    await expect(draft([{ partId: a, quantity: "1" }])).rejects.toThrow(/must be open and keep stock/);
    await db.delete(schema.branchProduct).where(eq(schema.branchProduct.garageId, garageId));
    const t = await sent([{ partId: a, quantity: "2" }]);
    await track(false);
    await expect(draft([{ partId: a, quantity: "1" }])).rejects.toThrow(/Track Inventory/);
    expect(await settle(t.id, "receive", ["2"])).toMatchObject({ status: "completed" });
    expect(await at(a)).toEqual([3, 0]);
  });

  it("gives arriving parts to jobs waiting for them, and keeps them off the reorder list on the way", async () => {
    const a = await newPart("10", { reorderLevel: "2" });
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: "RJ14ST1", registrationKey: `RJ14ST${stamp}`, qrToken: `st-${stamp}` }).returning({ id: schema.vehicle.id });
    const j = await db.transaction((tx) => checkInVehicle(tx, both as ServiceActor, { branchId: shopId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 1000 }));
    const wo = await db.transaction((tx) => createWorkOrder(tx, both as ServiceActor, { jobId: j.id, source: "manual", tasks: [], lines: [{ kind: "part", partId: a, description: "Part", quantity: "2", unitPrice: 100_00, taxRate: 1800 }] }));
    const due = async () => (await reorderList(db, { garageId, branchId: shopId })).rows.find((r) => r.partId === a);
    expect(await due()).toMatchObject({ waiting: "2" });
    const t = await sent([{ partId: a, quantity: "6" }]);
    expect(await due()).toBeUndefined();
    await settle(t.id, "receive", ["5"]);
    const [line] = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo.id));
    expect(line).toMatchObject({ availability: "reserved", reservedQuantity: "2.000" });
    expect(await level(a, shopId)).toMatchObject({ onHand: 5, reserved: 2 });
    await settle(t.id, "write_off", ["1"]);
  });

  it("never creates or loses stock or money, over random transfers", async () => {
    lock.on = true;
    let seed = 5;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const a = await newPart("50", { unit: "litre" }, 33_33);
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId: a, userId }, { quantity: "7.777", reason: "purchase_receipt", unitCost: 71_19 }));
    const start = await level(a, mainId);
    let lostQty = 0;
    let lostValue = 0;
    for (let i = 0; i < 14; i++) {
      const [from, to] = rnd(2) ? [mainId, shopId] : [shopId, mainId];
      const free = toMilli((await level(a, from)).onHand.toFixed(3));
      if (free === 0) continue;
      const total = 1 + rnd(free);
      const t = await draft([{ partId: a, quantity: fromMilli(total) }], both, from, to);
      await send(t.id);
      let left = total;
      while (left > 0) {
        const q = rnd(3) ? 1 + rnd(left) : left;
        const kind = (["receive", "receive", "bring_back", "write_off"] as const)[rnd(4)]!;
        await settle(t.id, kind, [fromMilli(q)]);
        left -= q;
        const [l] = await linesOf(t.id);
        const [m, s] = [await level(a, mainId), await level(a, shopId)];
        // Both branches, plus what is on the road, plus what was lost, is what there was.
        const lost = toMilli(l!.writtenOff);
        const road = left;
        expect(toMilli(m.onHand.toFixed(3)) + toMilli(s.onHand.toFixed(3)) + road + lost + lostQty).toBe(toMilli(start.onHand.toFixed(3)));
      }
      expect(await statusOf(t.id)).toBe("completed");
      const [l] = await linesOf(t.id);
      const moved = await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.refId, t.id));
      const back = moved.filter((x) => x.reason === "transfer_in").reduce((n, x) => n + x.value!, 0);
      const out = -moved.filter((x) => x.reason === "transfer_out").reduce((n, x) => n + x.value!, 0);
      expect(out).toBe(l!.value);
      if (toMilli(l!.writtenOff) === 0) expect(back).toBe(out); // to the paisa, however it was split
      lostQty += toMilli(l!.writtenOff);
      lostValue += out - back;
    }
    const [m, s] = [await level(a, mainId), await level(a, shopId)];
    expect(m.value! + (s.value ?? 0) + lostValue).toBe(start.value);
  });

  it("needs edit to change anything, and shows a transfer to both branches only", async () => {
    const actions = await import("@bms-carvolf/core/features/inventory/transfers/actions");
    const q = await import("@bms-carvolf/core/features/inventory/transfers/queries");
    const a = await newPart("5", { name: "Wiper blade" });
    const as = (who: TransferActor, rights: string[]) => {
      session.ctx = { ...who, branch: who.branches[0] ?? both.branches[0] };
      session.rights = rights;
    };
    const body = { fromBranchId: mainId, toBranchId: shopId, note: "", intent: "send" as const, lines: [{ partId: a, quantity: "2" }] };
    as(atMain, ["view", "create"]);
    expect(await actions.saveTransferAction(null, body)).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    as(atMain, ["view", "edit"]);
    expect(await actions.saveTransferAction(null, { ...body, toBranchId: mainId })).toMatchObject({ ok: false, fieldErrors: { toBranchId: [expect.any(String)] } });
    // Saved and sent together, or not at all.
    const count = () => db.$count(schema.stockTransfer, eq(schema.stockTransfer.garageId, garageId));
    const before = await count();
    expect(await actions.saveTransferAction(null, { ...body, lines: [{ partId: a, quantity: "9" }] })).toMatchObject({ ok: false, message: expect.stringMatching(/Only 5 in stock/) });
    expect(await count()).toBe(before);
    const r = await actions.saveTransferAction(null, body);
    if (!r.ok) throw new Error(r.message);
    const page = { page: 1, size: 50, sort: undefined, q: "wiper" };
    expect((await q.listTransfers(page)).rows).toMatchObject([{ id: r.data.id, from: "Main", to: "Shop", status: "sent", settled: false }]);
    expect((await q.getTransfer(r.data.id))!.own).toEqual({ from: true, to: false });
    const [line] = (await q.getTransfer(r.data.id))!.lines;
    as(atShop, ["view", "edit"]);
    expect((await q.listTransfers(page)).arriving).toBe(1);
    expect(await actions.settleTransferAction(r.data.id, { kind: "receive", reason: "", lines: [{ lineId: line!.id, quantity: "1" }] })).toMatchObject({ ok: true, message: expect.stringMatching(/1 part is still on the way/) });
    expect((await q.listTransfers(page)).rows[0]).toMatchObject({ settled: true, status: "sent" });
    as(atMain, ["view", "edit"]);
    expect(await actions.settleTransferAction(r.data.id, { kind: "write_off", reason: " ", lines: [{ lineId: line!.id, quantity: "1" }] })).toMatchObject({ ok: false, fieldErrors: { reason: [expect.any(String)] } });
    expect(await actions.settleTransferAction(r.data.id, { kind: "bring_back", reason: "", lines: [{ lineId: line!.id, quantity: "1" }] })).toMatchObject({ ok: true });
    as({ ...both, branches: [{ ...both.branches[0]!, id: crypto.randomUUID() }] }, ["view"]);
    expect(await q.getTransfer(r.data.id)).toBeNull();
    expect((await q.listTransfers(page)).total).toBe(0);
  });
});
