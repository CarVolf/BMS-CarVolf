import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { createPurchaseOrder, receivePurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { cancelSupplierReturn, createSupplierReturn } from "@bms-carvolf/core/features/inventory/supplier-returns/service";
import { applyReturnCredit, cancelSupplierPayment, deleteDraftBill, postSupplierBill, recordSupplierPayment, removeReturnCredit, saveSupplierBill, voidSupplierBill, type BillActor, type SaveBillInput } from "@bms-carvolf/core/features/inventory/supplier-bills/service";
import { billDifferences, creditsLeft, supplierBalances, unbilledReceipts } from "@bms-carvolf/core/features/inventory/supplier-bills/statement";
import { addDays } from "@bms-carvolf/core/features/inventory/supplier-bills/money";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";

const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({ ForbiddenError: class extends Error {}, assertCan: async () => auth.ctx, requireModule: async () => auth.ctx }));
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

/* What suppliers charge: entered once, never overpaid, and always adding up. */
describe.skipIf(!url)("supplier bills (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 6 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `sb-${stamp}`;
  const today = todayIST();
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let partId = "";
  let ctx: BillActor;
  let mainOnly: BillActor;
  let seq = 0;

  const newSupplier = async (over: Partial<typeof schema.supplier.$inferInsert> = {}) => (await db.insert(schema.supplier).values({ garageId, name: `Supplier ${++seq}`, ...over }).returning({ id: schema.supplier.id }))[0]!.id;
  const input = (supplierId: string, over: Partial<SaveBillInput> = {}): SaveBillInput => ({
    supplierId,
    branchId: mainId,
    supplierBillNo: `B-${++seq}`,
    billDate: today,
    interState: false,
    lines: [{ description: "Brake pads", quantity: "1", unitCost: 1000_00, taxRate: 0 }],
    ...over,
  });
  const save = (i: SaveBillInput, id: string | null = null, who = ctx) => db.transaction((tx) => saveSupplierBill(tx, who, id, i));
  const post = (id: string) => db.transaction((tx) => postSupplierBill(tx, ctx, id));
  /** A posted bill for this many paise. */
  const owed = async (supplierId: string, total = 1000_00, over: Partial<SaveBillInput> = {}) => {
    const { id } = await save(input(supplierId, { lines: [{ description: "Parts", quantity: "1", unitCost: total, taxRate: 0 }], ...over }));
    await post(id);
    return id;
  };
  const pay = (supplierId: string, allocations: { billId: string; amount: number }[], over: Partial<Parameters<typeof recordSupplierPayment>[2]> = {}, who = ctx) =>
    db.transaction((tx) => recordSupplierPayment(tx, who, { supplierId, method: "cash", amount: allocations.reduce((n, a) => n + a.amount, 0), paidOn: today, allocations, ...over }));
  const bill = async (id: string) => (await db.select().from(schema.supplierBill).where(eq(schema.supplierBill.id, id)))[0]!;
  const balance = async (supplierId: string, on = today) => (await supplierBalances(db, garageId, [mainId, shopId], on)).find((b) => b.supplierId === supplierId);
  /** Two pads received on an order from this supplier, at ₹500. */
  async function ordered(supplierId: string, quantity = "10", unitCost: number | null = 500_00) {
    const po = await db.transaction((tx) => createPurchaseOrder(tx, ctx, { supplierId, branchId: mainId, lines: [{ partId, quantity, unitCost }] }, "pending"));
    const [line] = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po.id));
    await db.transaction((tx) => receivePurchaseOrder(tx, ctx, po.id, [{ lineId: line!.id, quantity }]));
    return { ...po, lineId: line!.id };
  }
  /** Sent back: the supplier owes this many × ₹500, and 18% GST. */
  async function returned(supplierId: string, quantity: string) {
    const po = await ordered(supplierId);
    return db.transaction((tx) => createSupplierReturn(tx, ctx, { source: { kind: "purchase_order", id: po.id }, reason: "damaged", note: undefined, lines: [{ lineId: po.lineId, quantity }] }));
  }
  const credit = (returnId: string, billId: string, amount: number) => db.transaction((tx) => applyReturnCredit(tx, ctx, { returnId, billId, amount }));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SB${stamp}`, name: "Bill Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "PAD-1", name: "Brake pads", sellingPrice: 900_00, taxRate: 1800 }).returning({ id: schema.part.id });
    partId = p!.id;
    ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Bill Garage", code: `SB${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "garage_admin", roleName: "Garage Admin" },
      branches: [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })),
    } as unknown as BillActor;
    mainOnly = { ...ctx, branches: [ctx.branches[0]!] };
    auth.ctx = ctx;
  });
  afterAll(async () => {
    if (garageId) {
      for (const t of [schema.supplierPayment, schema.supplierCreditAllocation, schema.supplierBill, schema.supplierReturn, schema.purchaseOrder, schema.stockMovement] as const) await db.delete(t).where(eq(t.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("drafts a bill, changes it, posts it with a number, and never moves stock", async () => {
    const sup = await newSupplier({ paymentTermsDays: 30 });
    const billDate = addDays(today, -10);
    const { id } = await save(input(sup, { billDate, lines: [{ partId, description: " Brake pads ", quantity: "2", unitCost: 500_00, taxRate: 1800 }, { description: "Freight", quantity: "1", unitCost: 100_00, taxRate: 0 }] }));
    expect(await bill(id)).toMatchObject({ status: "draft", number: null, taxableAmount: 1100_00, cgst: 90_00, sgst: 90_00, total: 1280_00, dueDate: addDays(billDate, 30) });
    expect(await balance(sup)).toBeUndefined(); // a draft is not owed
    await save(input(sup, { billDate, interState: true, total: 1181_00, lines: [{ partId, description: "Brake pads", quantity: "2", unitCost: 500_00, taxRate: 1800 }] }), id);
    expect(await bill(id)).toMatchObject({ igst: 180_00, cgst: 0, total: 1181_00, roundOff: 1_00 });
    expect(await db.$count(schema.supplierBillLine, eq(schema.supplierBillLine.billId, id))).toBe(1);
    const before = await db.$count(schema.stockMovement, eq(schema.stockMovement.garageId, garageId));
    expect((await post(id)).number).toMatch(/^SB-\d{4}$/);
    expect(await balance(sup)).toMatchObject({ billed: 1181_00, owed: 1181_00, ages: { not_due: 1181_00 } });
    expect(await db.$count(schema.stockMovement, eq(schema.stockMovement.garageId, garageId))).toBe(before);
    await expect(save(input(sup), id)).rejects.toThrow(/posted, so it can't change/);
    await expect(post(id)).rejects.toThrow(/already posted/);
    await expect(db.transaction((tx) => deleteDraftBill(tx, ctx, id))).rejects.toThrow(/Only a draft/);
  });

  it("refuses what can't be right", async () => {
    const sup = await newSupplier();
    const line = { description: "Pads", quantity: "1", unitCost: 1000_00, taxRate: 1800 };
    await expect(save(input(sup, { billDate: addDays(today, 1) }))).rejects.toThrow(/future/);
    await expect(save(input(sup, { dueDate: addDays(today, -1) }))).rejects.toThrow(/before the bill date/);
    await expect(save(input(sup, { supplierBillNo: "  " }))).rejects.toThrow(/bill number/);
    await expect(save(input(sup, { lines: [] }))).rejects.toThrow(/at least one line/);
    await expect(save(input(sup, { lines: [{ ...line, quantity: "0" }] }))).rejects.toThrow(/quantity for Pads/);
    await expect(save(input(sup, { lines: [line], total: 1000_00 }))).rejects.toThrow(/lines come to .*1,180.* total is .*1,000/);
    await expect(save(input(sup, { branchId: shopId }), null, mainOnly)).rejects.toThrow(/branch you work at/);
    await expect(save(input("00000000-0000-7000-8000-000000000009"))).rejects.toThrow(/Choose the supplier/);
    // Goods that came from someone else.
    const other = await ordered(await newSupplier());
    await expect(save(input(sup, { lines: [{ ...line, purchaseOrderLineId: other.lineId }] }))).rejects.toThrow(/wasn't received from this supplier/);
  });

  it("takes a supplier's bill number once in a financial year, whatever the case, until it's voided", async () => {
    const sup = await newSupplier();
    const first = await owed(sup, 500_00, { supplierBillNo: "INV/77", billDate: "2026-04-01" });
    await expect(save(input(sup, { supplierBillNo: "inv/77 ", billDate: "2026-09-01" }))).rejects.toThrow(/already entered for 2026-27 as SB-/);
    await save(input(sup, { supplierBillNo: "INV/77", billDate: "2026-03-31" })); // the year before
    await save(input(await newSupplier(), { supplierBillNo: "INV/77", billDate: "2026-04-01" })); // someone else's
    await db.transaction((tx) => voidSupplierBill(tx, ctx, first, "Typed the wrong amount"));
    await save(input(sup, { supplierBillNo: "INV/77", billDate: "2026-04-02" }));
    // Two people entering the same paper at once: one of them is told.
    const twice = await Promise.allSettled([1, 2].map(() => save(input(sup, { supplierBillNo: "SAME" }))));
    expect(twice.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((twice.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/already entered/);
  });

  it("pays several bills at once, and owes them again when the payment is cancelled", async () => {
    const sup = await newSupplier();
    const [a, b] = [await owed(sup, 1000_00), await owed(sup, 600_00, { branchId: shopId })];
    await expect(pay(sup, [{ billId: a, amount: 400_00 }], { amount: 500_00 })).rejects.toThrow(/must add up/);
    await expect(pay(sup, [{ billId: a, amount: 1000_01 }])).rejects.toThrow(/Only ₹1,000/);
    await expect(pay(sup, [{ billId: a, amount: 1_00 }], { method: "cheque" })).rejects.toThrow(/cheque number/);
    await expect(pay(sup, [{ billId: a, amount: 1_00 }], { paidOn: addDays(today, 1) })).rejects.toThrow(/future/);
    await expect(pay(await newSupplier(), [{ billId: a, amount: 1_00 }])).rejects.toThrow(/another supplier/);
    await expect(pay(sup, [{ billId: b, amount: 1_00 }], {}, mainOnly)).rejects.toThrow(/branch you don't work at/);
    const draft = await save(input(sup));
    await expect(pay(sup, [{ billId: draft.id, amount: 1_00 }])).rejects.toThrow(/draft/);
    const p = await pay(sup, [{ billId: a, amount: 1000_00 }, { billId: b, amount: 200_00 }], { method: "bank_transfer", reference: "UTR123" });
    expect(p.number).toMatch(/^SP-\d{4}$/);
    expect(await balance(sup)).toMatchObject({ billed: 1600_00, paid: 1200_00, owed: 400_00 });
    await expect(pay(sup, [{ billId: a, amount: 1_00 }])).rejects.toThrow(/already settled/);
    await expect(db.transaction((tx) => voidSupplierBill(tx, ctx, b, "Wrong"))).rejects.toThrow(/₹200.*already paid.*Cancel the payment first/);
    await expect(db.transaction((tx) => cancelSupplierPayment(tx, ctx, p.id, " "))).rejects.toThrow(/reason/);
    await db.transaction((tx) => cancelSupplierPayment(tx, ctx, p.id, "Cheque returned"));
    expect(await balance(sup)).toMatchObject({ paid: 0, owed: 1600_00 });
    await expect(db.transaction((tx) => cancelSupplierPayment(tx, ctx, p.id, "Again"))).rejects.toThrow(/already cancelled/);
    await db.transaction((tx) => voidSupplierBill(tx, ctx, b, "Wrong"));
    expect(await balance(sup)).toMatchObject({ billed: 1000_00, owed: 1000_00 });
  });

  it("settles a bill with a return's credit, and gives it back", async () => {
    const sup = await newSupplier();
    const ret = await returned(sup, "2"); // 2 × 500 + 18% = 1180
    const [a, b] = [await owed(sup, 1000_00), await owed(sup, 500_00)];
    expect(await balance(sup)).toMatchObject({ owed: 1500_00, creditLeft: 1180_00 });
    await expect(credit(ret.id, a, 1000_01)).rejects.toThrow(/Only ₹1,000/);
    await credit(ret.id, a, 600_00);
    await credit(ret.id, a, 400_00); // the rest of the same bill
    await expect(credit(ret.id, b, 200_00)).rejects.toThrow(/only ₹180.* left/);
    await credit(ret.id, b, 180_00);
    expect(await balance(sup)).toMatchObject({ billed: 1500_00, credited: 1180_00, owed: 320_00, creditLeft: 0 });
    expect(await creditsLeft(db, garageId, [mainId], sup)).toEqual([]);
    await expect(db.transaction((tx) => cancelSupplierReturn(tx, ctx, ret.id))).rejects.toThrow(/credit is used on SB-.*Take it off/);
    await expect(credit(ret.id, await owed(await newSupplier()), 1_00)).rejects.toThrow(/no credit left/);
    await db.transaction((tx) => removeReturnCredit(tx, ctx, { returnId: ret.id, billId: b }));
    await db.transaction((tx) => voidSupplierBill(tx, ctx, a, "Entered twice")); // frees its credit
    expect(await balance(sup)).toMatchObject({ billed: 500_00, credited: 0, owed: 500_00, creditLeft: 1180_00 });
    const stock = Number((await db.transaction((tx) => readLevel(tx, { garageId, branchId: mainId, partId }))).onHand);
    await db.transaction((tx) => cancelSupplierReturn(tx, ctx, ret.id));
    expect(Number((await db.transaction((tx) => readLevel(tx, { garageId, branchId: mainId, partId }))).onHand)).toBe(stock + 2);
    await expect(credit(ret.id, b, 1_00)).rejects.toThrow(/was cancelled/);
  });

  it("offers what came in and isn't billed, and shows where a bill differs", async () => {
    const sup = await newSupplier();
    const po = await ordered(sup, "10");
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId, userId }, { quantity: "4", reason: "purchase_receipt", unitCost: 450_00, refType: "supplier", refId: sup }));
    const start = await unbilledReceipts(db, garageId, sup, mainId);
    expect(start.map((u) => [u.from, u.quantity, u.unitCost])).toEqual([[po.number, "10", 500_00], ["Part In", "4", 450_00]]);
    const move = start[1]!.id;
    const l = (over: object) => ({ description: "Brake pads", quantity: "6", unitCost: 500_00, taxRate: 1800, ...over });
    const one = await save(input(sup, { lines: [l({ purchaseOrderLineId: po.lineId })] }));
    expect((await unbilledReceipts(db, garageId, sup, mainId)).map((u) => u.quantity)).toEqual(["4", "4"]);
    expect((await unbilledReceipts(db, garageId, sup, mainId, one.id)).map((u) => u.quantity)).toEqual(["10", "4"]); // editing that draft
    // Five charged where four are left, ₹20 dearer; the Part In as received; freight matches nothing.
    const two = await save(input(sup, { lines: [l({ purchaseOrderLineId: po.lineId, quantity: "5", unitCost: 520_00 }), l({ stockMovementId: move, quantity: "4", unitCost: 450_00 }), l({ description: "Freight", quantity: "1" })] }));
    expect(await billDifferences(db, garageId, two.id)).toMatchObject([{ expected: "4", quantity: "1", price: 20_00 }, { expected: "4", quantity: "0", price: 0 }]);
    expect(await unbilledReceipts(db, garageId, sup, mainId)).toEqual([]);
    await db.transaction((tx) => deleteDraftBill(tx, ctx, two.id));
    expect(await unbilledReceipts(db, garageId, sup, mainId)).toHaveLength(2);
    expect(await unbilledReceipts(db, garageId, sup, shopId)).toEqual([]);
    await expect(save(input(sup, { lines: [l({ purchaseOrderLineId: po.lineId }), l({ purchaseOrderLineId: po.lineId })] }))).rejects.toThrow(/twice/);
  });

  it("ages what is owed by due date, for the branches asked for", async () => {
    const sup = await newSupplier();
    const day = (n: number) => addDays("2026-12-20", -n);
    for (const [n, total] of [[0, 1_00], [5, 2_00], [45, 4_00], [75, 8_00], [120, 16_00]] as const) await owed(sup, total, { billDate: day(n) });
    await owed(sup, 32_00, { billDate: day(5), branchId: shopId });
    expect((await balance(sup, "2026-12-20"))!.ages).toEqual({ not_due: 1_00, d1_30: 34_00, d31_60: 4_00, d61_90: 8_00, d90_plus: 16_00 });
    expect((await supplierBalances(db, garageId, [mainId], "2026-12-20")).find((b) => b.supplierId === sup)!.owed).toBe(31_00);
    expect(await supplierBalances(db, garageId, [], "2026-12-20")).toEqual([]);
  });

  it("never overpays when several people settle the same bills at once, in any order", async () => {
    const sup = await newSupplier();
    for (let i = 0; i < 6; i++) {
      const [a, b] = [await owed(sup, 1000_00), await owed(sup, 1000_00)];
      const ret = await returned(sup, "1"); // 590 of credit
      const half = (x: string, y: string) => () => pay(sup, [{ billId: x, amount: 600_00 }, { billId: y, amount: 600_00 }]);
      const results = await Promise.allSettled([half(a, b), half(b, a), () => credit(ret.id, a, 590_00), () => credit(ret.id, b, 590_00), () => db.transaction((tx) => cancelSupplierReturn(tx, ctx, ret.id))].map((f) => f()));
      for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ name: expect.stringMatching(/^Supplier(Bill|Return)Error$/) }); // refused, never a database error
      for (const id of [a, b]) {
        const x = await bill(id);
        expect(x.amountPaid + x.amountCredited).toBeLessThanOrEqual(x.total);
      }
    }
  }, 60_000);

  it("keeps billed = paid + credited + owed through a long random run", async () => {
    const sup = await newSupplier();
    let s = 7;
    const rnd = (n: number) => (s = (s * 1103515245 + 12345) % 2147483648) % n;
    const bills: string[] = [];
    const payments: string[] = [];
    const returns: string[] = [];
    const pick = (xs: string[]) => xs[rnd(xs.length)]!;
    let done = 0;
    for (let i = 0; i < 150; i++) {
      const step = [
        async () => bills.push(await owed(sup, (1 + rnd(90)) * 10_00)),
        async () => returns.push((await returned(sup, String(1 + rnd(3)))).id),
        async () => payments.push((await pay(sup, [...new Set([pick(bills), pick(bills)])].map((billId) => ({ billId, amount: (1 + rnd(40)) * 10_00 })))).id),
        async () => payments.push((await pay(sup, [{ billId: pick(bills), amount: (1 + rnd(40)) * 10_00 }])).id),
        async () => db.transaction((tx) => cancelSupplierPayment(tx, ctx, pick(payments), "Returned")),
        async () => credit(pick(returns), pick(bills), (1 + rnd(40)) * 10_00),
        async () => db.transaction((tx) => removeReturnCredit(tx, ctx, { returnId: pick(returns), billId: pick(bills) })),
        async () => db.transaction((tx) => voidSupplierBill(tx, ctx, pick(bills), "Wrong")),
        async () => db.transaction((tx) => cancelSupplierReturn(tx, ctx, pick(returns))),
      ][i < 4 ? i % 2 : i < 6 ? 3 : rnd(9)]!;
      try {
        await step();
        done++;
      } catch (err) {
        expect((err as Error).name).toMatch(/^Supplier(Bill|Return)Error$/);
      }
    }
    expect(done).toBeGreaterThan(50);
    // The amounts on each bill are what its payments and credits add up to.
    for (const id of bills) {
      const x = await bill(id);
      const [paid] = await db.select({ n: sql<string>`coalesce(sum(${schema.supplierPaymentAllocation.amount}), 0)` }).from(schema.supplierPaymentAllocation).innerJoin(schema.supplierPayment, eq(schema.supplierPayment.id, schema.supplierPaymentAllocation.paymentId)).where(and(eq(schema.supplierPaymentAllocation.billId, id), isNull(schema.supplierPayment.cancelledAt)));
      const [used] = await db.select({ n: sql<string>`coalesce(sum(${schema.supplierCreditAllocation.amount}), 0)` }).from(schema.supplierCreditAllocation).where(eq(schema.supplierCreditAllocation.billId, id));
      expect([x.amountPaid, x.amountCredited]).toEqual([Number(paid!.n), Number(used!.n)]);
    }
    const b = (await balance(sup))!;
    expect(b.owed).toBe(b.billed - b.paid - b.credited);
    expect(Object.values(b.ages).reduce((n, v) => n + v, 0)).toBe(b.owed);
    const live = await db.select({ total: schema.supplierReturn.total }).from(schema.supplierReturn).where(and(eq(schema.supplierReturn.supplierId, sup), isNull(schema.supplierReturn.cancelledAt)));
    expect(b.creditLeft + b.credited).toBe(live.reduce((n, r) => n + r.total, 0));
  }, 60_000);

  it("keeps a supplier that is owed money, and archives one with settled bills", async () => {
    const { deleteSupplier } = await import("@bms-carvolf/core/features/inventory/suppliers/actions");
    const sup = await newSupplier();
    const id = await owed(sup);
    expect(await deleteSupplier(sup)).toMatchObject({ ok: false, message: expect.stringMatching(/unpaid bills/) });
    await pay(sup, [{ billId: id, amount: 1000_00 }]);
    expect(await deleteSupplier(sup)).toMatchObject({ ok: true });
    expect((await db.select().from(schema.supplier).where(eq(schema.supplier.id, sup)))[0]!.deletedAt).not.toBeNull();
    await expect(save(input(sup))).rejects.toThrow(/Choose the supplier/);
  });
});
