import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, readLevel, reserveStock } from "@bms-carvolf/core/server/inventory/stock";
import { createPurchaseOrder, receivePurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { cancelSupplierReturn, createSupplierReturn, type ReturnActor } from "@bms-carvolf/core/features/inventory/supplier-returns/service";
import type { SupplierReturnValues } from "@bms-carvolf/core/features/inventory/supplier-returns/schemas";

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

/* Goods sent back to suppliers: never more than came in, stock and credit together, and undone cleanly. */
describe.skipIf(!url)("supplier returns (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 4 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `sr-${stamp}`;
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let supplierId = "";
  let ctx: ReturnActor;
  let seq = 0;

  const track = (on: boolean) =>
    db
      .insert(schema.garageSetting)
      .values({ garageId, key: "inventory", value: { trackQuantity: on } })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value: { trackQuantity: on } } });
  const scope = (partId: string) => ({ garageId, branchId: mainId, partId, userId });
  const onHand = async (partId: string) => Number((await db.transaction((tx) => readLevel(tx, scope(partId)))).onHand);
  async function newPart(name?: string) {
    const n = ++seq;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `SR-${n}`, name: name ?? `Part ${n}`, sellingPrice: 100_00, purchasePrice: 60_00, taxRate: 1800 }).returning({ id: schema.part.id });
    return p!.id;
  }
  /** An order received in full or in part. */
  async function bought(lines: { partId: string; quantity: string; received?: string; unitCost?: number | null }[], branchId = mainId) {
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId, branchId, lines: lines.map(({ partId, quantity, unitCost = 50_00 }) => ({ partId, quantity, unitCost })) }, "pending"));
    const rows = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
    const lineIds = lines.map((l) => rows.find((r) => r.partId === l.partId)!.id);
    await db.transaction((tx) => receivePurchaseOrder(tx, ctx, po.id, lines.map((l, i) => ({ lineId: lineIds[i]!, quantity: l.received ?? l.quantity }))));
    return { ...po, lineIds };
  }
  const input = (source: SupplierReturnValues["source"], lines: { lineId: string; quantity: string }[]): SupplierReturnValues => ({ source, reason: "damaged", note: undefined, lines });
  const giveBack = (poId: string, lines: { lineId: string; quantity: string }[], who = ctx) => db.transaction((tx) => createSupplierReturn(tx, who, input({ kind: "purchase_order", id: poId }, lines)));
  const cancel = (id: string) => db.transaction((tx) => cancelSupplierReturn(tx, ctx, id));
  const moves = (id: string) => db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.refType, "supplier_return"), eq(schema.stockMovement.refId, id)));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SR${stamp}`, name: "Return Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await track(true);
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    const [s] = await db.insert(schema.supplier).values({ garageId, name: "City Spares", isDefault: true }).returning({ id: schema.supplier.id });
    supplierId = s!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Return Garage", code: `SR${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
      branches: [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })),
    };
    session.ctx = { ...ctx, branch: ctx.branches[0] };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.supplierReturn).where(eq(schema.supplierReturn.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("takes stock out, works out the credit with GST at the price paid, and leaves the order as received", async () => {
    const [a, b] = [await newPart(), await newPart()];
    const po = await bought([{ partId: a, quantity: "10" }, { partId: b, quantity: "4", unitCost: null }]);
    await db.update(schema.part).set({ purchasePrice: 99_00 }).where(eq(schema.part.id, a)); // today's price doesn't matter
    const r = await giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "2.5" }, { lineId: po.lineIds[1]!, quantity: "0" }]);
    expect(r).toMatchObject({ number: "SR-0001", total: 148_00 }); // 2.5 × ₹50 + 18% = ₹147.50, rounded to the rupee as orders are
    expect(await onHand(a)).toBe(7.5);
    expect(await onHand(b)).toBe(4);
    expect(await moves(r.id)).toMatchObject([{ partId: a, quantity: "-2.500", reason: "supplier_return", unitCost: 50_00, note: "SR-0001" }]);
    const [order] = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, po.id));
    const [line] = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.id, po.lineIds[0]!));
    expect([order!.status, line!.quantityReceived]).toEqual(["received", "10.000"]);
    // No price was ever recorded: it can go back, with nothing to claim.
    expect((await giveBack(po.id, [{ lineId: po.lineIds[1]!, quantity: "1" }])).total).toBe(0);
  });

  it("never returns more than came in, across several returns and two people at once", async () => {
    const a = await newPart("Oil filter");
    const po = await bought([{ partId: a, quantity: "10", received: "6" }]);
    const l = po.lineIds[0]!;
    await expect(giveBack(po.id, [{ lineId: l, quantity: "7" }])).rejects.toThrow("Only 6 of Oil filter can still be returned.");
    const both = await Promise.allSettled([giveBack(po.id, [{ lineId: l, quantity: "4" }]), giveBack(po.id, [{ lineId: l, quantity: "4" }])]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await onHand(a)).toBe(2);
    await expect(giveBack(po.id, [{ lineId: l, quantity: "2.001" }])).rejects.toThrow(/Only 2 of/);
    await giveBack(po.id, [{ lineId: l, quantity: "2" }]);
    await expect(giveBack(po.id, [{ lineId: l, quantity: "1" }])).rejects.toThrow(/nothing left to return/);
    await expect(giveBack(po.id, [{ lineId: l, quantity: "0" }])).rejects.toThrow(/at least one part/);
  });

  it("refuses parts held for job cards or already used, and changes nothing", async () => {
    const [held, free] = [await newPart("Brake pads"), await newPart()];
    const po = await bought([{ partId: held, quantity: "3" }, { partId: free, quantity: "3" }]);
    await db.transaction((tx) => reserveStock(tx, scope(held), "2"));
    await expect(giveBack(po.id, [{ lineId: po.lineIds[1]!, quantity: "1" }, { lineId: po.lineIds[0]!, quantity: "2" }])).rejects.toThrow(/Brake pads: .*reserved for open job cards; only 1/);
    expect([await onHand(held), await onHand(free)]).toEqual([3, 3]);
    await giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "1" }]);
    await db.transaction((tx) => adjustStock(tx, scope(free), { quantity: "-3", reason: "counter_sale" }));
    await expect(giveBack(po.id, [{ lineId: po.lineIds[1]!, quantity: "1" }])).rejects.toThrow(/Only 0 in stock/);
  });

  it("returns a Part In to the supplier it names, and only that", async () => {
    const a = await newPart();
    await db.transaction((tx) => adjustStock(tx, scope(a), { quantity: "5", reason: "purchase_receipt", unitCost: 48_00, refType: "supplier", refId: supplierId, note: "Bill 77" }));
    await db.transaction((tx) => adjustStock(tx, scope(a), { quantity: "5", reason: "purchase_receipt" }));
    const rows = await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.partId, a));
    const named = rows.find((r) => r.refId)!;
    const from = (id: string, quantity: string) => db.transaction((tx) => createSupplierReturn(tx, ctx, input({ kind: "part_in", id }, [{ lineId: id, quantity }])));
    expect(await from(named.id, "2")).toMatchObject({ total: 113_00 });
    await expect(from(named.id, "4")).rejects.toThrow(/Only 3/);
    await expect(from(rows.find((r) => !r.refId)!.id, "1")).rejects.toThrow(/recorded with a supplier/);
    session.rights = ["view"];
    const { listPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/queries");
    const list = (await listPartIn({ page: 1, size: 50, sort: undefined }, {})).rows.filter((r) => r.partId === a);
    expect(list.map((r) => r.returnable).sort()).toEqual(["3", null]);
  });

  it("puts goods back once when a return is cancelled, and they can go back again", async () => {
    const a = await newPart();
    const po = await bought([{ partId: a, quantity: "4" }]);
    const r = await giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "4" }]);
    expect(await onHand(a)).toBe(0);
    const twice = await Promise.allSettled([cancel(r.id), cancel(r.id)]);
    expect(twice.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await onHand(a)).toBe(4);
    expect((await moves(r.id)).map((m) => m.quantity).sort()).toEqual(["-4.000", "4.000"]);
    await giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "4" }]);
    expect(await onHand(a)).toBe(0);
  });

  it("moves no stock where it isn't counted, even if counting is on by the time it is cancelled", async () => {
    const a = await newPart();
    await track(false);
    const po = await bought([{ partId: a, quantity: "4" }]);
    const r = await giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "1" }]);
    expect(r.total).toBe(59_00);
    await expect(giveBack(po.id, [{ lineId: po.lineIds[0]!, quantity: "4" }])).rejects.toThrow(/Only 3/);
    await track(true);
    await cancel(r.id);
    expect(await onHand(a)).toBe(0);
    expect(await moves(r.id)).toEqual([]);
  });

  it("stays inside the garage and the person's branches", async () => {
    const a = await newPart();
    const po = await bought([{ partId: a, quantity: "4" }], shopId);
    const other = await bought([{ partId: a, quantity: "4" }]);
    const lines = [{ lineId: po.lineIds[0]!, quantity: "1" }];
    await expect(giveBack(po.id, lines, { ...ctx, branches: [ctx.branches[0]!] })).rejects.toThrow(/branch you don't work at/);
    await expect(giveBack(other.id, lines)).rejects.toThrow(/isn't on PO-/);
    const [g2] = await db.insert(schema.garage).values({ code: `SX${stamp}`, name: "Other", status: "active" }).returning({ id: schema.garage.id });
    await expect(giveBack(po.id, lines, { ...ctx, garage: { ...ctx.garage, id: g2!.id } })).rejects.toThrow(/no longer exists/);
    await db.delete(schema.garage).where(eq(schema.garage.id, g2!.id));
  });

  it("needs edit to return and delete to cancel, and shows on the order, the list and the stock card", async () => {
    const { createReturnAction, cancelReturnAction } = await import("@bms-carvolf/core/features/inventory/supplier-returns/actions");
    const q = await import("@bms-carvolf/core/features/inventory/supplier-returns/queries");
    const { getPurchaseOrder } = await import("@bms-carvolf/core/features/inventory/purchase-orders/queries");
    const { getPart } = await import("@bms-carvolf/core/features/inventory/parts/queries");
    const a = await newPart("Wiper blade");
    const po = await bought([{ partId: a, quantity: "4" }]);
    const body = { source: { kind: "purchase_order" as const, id: po.id }, reason: "faulty" as const, note: "", lines: [{ lineId: po.lineIds[0]!, quantity: "3" }] };
    session.rights = ["view", "create"];
    expect(await createReturnAction(body)).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    session.rights = ["view", "edit"];
    expect(await createReturnAction({ ...body, reason: "other" })).toMatchObject({ ok: false, fieldErrors: { note: [expect.any(String)] } });
    const r = await createReturnAction(body);
    if (!r.ok) throw new Error(r.message);
    expect(await cancelReturnAction(r.data.id)).toMatchObject({ ok: false });

    const page = { page: 1, size: 50, sort: undefined };
    expect((await q.listSupplierReturns({ ...page, q: "wiper" })).rows).toMatchObject([{ id: r.data.id, poNumber: po.number, items: 1, total: 177_00, cancelled: false }]);
    expect((await q.getSupplierReturn(r.data.id))!.lines).toMatchObject([{ name: "Wiper blade", quantity: "3.000", unitCost: 50_00 }]);
    expect(await getPurchaseOrder(po.id)).toMatchObject({ lines: [{ quantityReceived: "4.000", quantityReturned: "3" }], returns: [{ id: r.data.id }] });
    const number = (await q.getSupplierReturn(r.data.id))!.ret.number;
    expect((await getPart(a))!.ledger[0]).toMatchObject({ reason: "supplier_return", ref: { kind: "supplier_return", id: r.data.id, label: number } });

    session.rights = ["view", "delete"];
    expect(await cancelReturnAction(r.data.id)).toMatchObject({ ok: true });
    // Someone at the other branch doesn't see it.
    const all = session.ctx;
    session.ctx = { ...ctx, branch: ctx.branches[1], branches: [ctx.branches[1]] };
    expect(await q.getSupplierReturn(r.data.id)).toBeNull();
    expect((await q.listSupplierReturns({ ...page, q: "wiper" })).total).toBe(0);
    session.ctx = all;
  });
});
