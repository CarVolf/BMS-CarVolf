import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { adjustStock } from "@bms-carvolf/core/server/inventory/stock";
import { addDays } from "@bms-carvolf/core/features/inventory/supplier-bills/money";
import type { SupplierBillInput } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right = "view") => {
    const c = session.ctx as { access: { permissions: Record<string, string[]> } };
    if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
    return c;
  };
  return { ForbiddenError, requireModule: check, assertCan: check };
});

const url = process.env.TEST_DATABASE_URL;

/* Supplier Bills as the screens use it: who may do what, what the lists and downloads say, and the alert. */
describe.skipIf(!url)("supplier bill screens (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `sbs-${stamp}`;
  const today = todayIST();
  const params = { page: 1, size: 25 };
  let garageId = "";
  let mainId = "";
  let shopId = "";
  let supplierId = "";
  let base: { branches: { id: string }[] };
  let seq = 0;

  let actions: typeof import("@bms-carvolf/core/features/inventory/supplier-bills/actions");
  let queries: typeof import("@bms-carvolf/core/features/inventory/supplier-bills/queries");

  const as = (bills: string[], over: object = {}) => (session.ctx = { ...base, access: { modules: ["inventory", "supplier_bills"], permissions: { supplier_bills: bills, inventory: ["view"] } }, ...over });
  const FULL = ["view", "create", "edit", "delete", "export"];
  const input = (over: Partial<SupplierBillInput> = {}): SupplierBillInput => ({
    supplierId, branchId: mainId, supplierBillNo: `S-${++seq}`, billDate: today, dueDate: "", interState: false, total: "", note: "", intent: "post",
    lines: [{ purchaseOrderLineId: "", stockMovementId: "", description: "Oil filter", quantity: "2", unitCost: "500", taxRate: "1800" }],
    ...over,
  });
  const enter = async (over: Partial<SupplierBillInput> = {}) => {
    const r = await actions.saveBillAction(null, input(over));
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.data.id;
  };
  const pay = (billId: string, amount: string) => actions.payBillsAction({ supplierId, method: "upi", reference: "", paidOn: today, note: "", allocations: [{ billId, amount }] });
  const states = async (status?: Parameters<typeof queries.listSupplierBills>[1] extends { status?: infer S } | undefined ? S : never) => (await queries.listSupplierBills(params, { status, supplier: supplierId })).rows.map((r) => [r.supplierBillNo, r.state]);

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/inventory/supplier-bills/actions");
    queries = await import("@bms-carvolf/core/features/inventory/supplier-bills/queries");
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SX${stamp}`, name: "Bill Garage", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const branches = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main", isPrimary: true }, { garageId, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
    [mainId, shopId] = branches.map((b) => b.id) as [string, string];
    base = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Bill Garage", code: `SX${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Store Keeper", roleKey: "inventory_manager", roleName: "Inventory Manager" },
      branch: { id: mainId, name: "Main", code: "MAIN" },
      branches: [mainId, shopId].map((id, i) => ({ id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "inventory"] })),
    } as never;
  });
  beforeEach(async () => {
    as(FULL);
    supplierId = (await db.insert(schema.supplier).values({ garageId, name: `Spares ${++seq}`, paymentTermsDays: 15 }).returning({ id: schema.supplier.id }))[0]!.id;
  });
  afterAll(async () => {
    if (garageId) {
      for (const t of [schema.supplierPayment, schema.supplierCreditAllocation, schema.supplierBill, schema.supplierReturn, schema.stockMovement] as const) await db.delete(t).where(eq(t.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("asks for the right each step needs", async () => {
    const no = { ok: false, message: expect.stringMatching(/permission/) };
    const draft = await enter({ intent: "draft" });
    const posted = await enter();
    as(["view"]);
    expect(await actions.saveBillAction(null, input())).toMatchObject(no);
    expect(await pay(posted, "100")).toMatchObject(no);
    as(["view", "create"]);
    expect(await actions.saveBillAction(null, input())).toMatchObject({ ok: false, message: expect.stringMatching(/Save it as a draft/) });
    expect(await actions.saveBillAction(null, input({ intent: "draft" }))).toMatchObject({ ok: true });
    expect(await actions.saveBillAction(draft, input({ intent: "draft" }))).toMatchObject(no);
    expect(await actions.postBillAction(draft)).toMatchObject(no);
    as(["view", "create", "edit"]);
    expect(await actions.postBillAction(draft)).toMatchObject({ ok: true });
    const paid = await pay(posted, "100");
    expect(paid).toMatchObject({ ok: true, message: expect.stringMatching(/^SP-\d+ recorded/) });
    expect(await actions.voidBillAction(draft, "Entered twice")).toMatchObject(no);
    expect(await actions.cancelPaymentAction(paid.ok ? paid.data.id : "", "Returned")).toMatchObject(no);
    as([]);
    await expect(queries.listSupplierBills(params)).rejects.toThrow(/permission/);
    await expect(queries.owedToSuppliers()).rejects.toThrow(/permission/);
    expect(await actions.unbilledAction(supplierId, mainId)).toEqual([]);
  });

  it("points at the field that is wrong", async () => {
    const bad = await actions.saveBillAction(null, input({ supplierBillNo: " ", total: "abc", lines: [{ description: "", quantity: "0", unitCost: "", taxRate: "1800" }] }));
    expect(bad).toMatchObject({ ok: false });
    expect(Object.keys((bad as { fieldErrors: object }).fieldErrors).sort()).toEqual(["lines.0.description", "lines.0.quantity", "lines.0.unitCost", "supplierBillNo", "total"]);
    const id = await enter();
    expect(await actions.payBillsAction({ supplierId, method: "cheque", reference: "", paidOn: today, note: "", allocations: [{ billId: id, amount: "" }] })).toMatchObject({ ok: false, fieldErrors: { reference: [expect.any(String)], allocations: [expect.any(String)] } });
    expect(await actions.voidBillAction(id, " ")).toMatchObject({ ok: false, message: "Give a reason." });
    expect(await actions.postBillAction("nope")).toMatchObject({ ok: false });
  });

  it("lists bills by what is still to pay, and only at the person's branches", async () => {
    const no = async (id: string) => (await db.select({ n: schema.supplierBill.supplierBillNo }).from(schema.supplierBill).where(eq(schema.supplierBill.id, id)))[0]!.n;
    const draft = await no(await enter({ intent: "draft" }));
    const unpaid = await no(await enter());
    const overdue = await no(await enter({ billDate: addDays(today, -20) })); // 15 days' terms
    const dueToday = await no(await enter({ billDate: addDays(today, -15) }));
    const partialId = await enter({ branchId: shopId });
    await pay(partialId, "80");
    const paidId = await enter();
    expect(await pay(paidId, "1180")).toMatchObject({ ok: true });
    const voidId = await enter();
    await actions.voidBillAction(voidId, "Wrong supplier");
    const partial = await no(partialId);
    expect(new Map((await states()) as [string, string][])).toEqual(new Map([[draft, "draft"], [unpaid, "unpaid"], [overdue, "overdue"], [dueToday, "unpaid"], [partial, "partial"], [await no(paidId), "paid"], [await no(voidId), "void"]]));
    // Each filter gives exactly the bills that read that way.
    for (const state of ["draft", "unpaid", "partial", "overdue", "paid", "void"] as const) {
      const got = await states(state);
      expect(got.length, state).toBe(state === "unpaid" ? 2 : 1);
      expect(got.every(([, s]) => s === state), state).toBe(true);
    }
    const owed = (await queries.owedToSuppliers()).find((r) => r.supplierId === supplierId)!;
    expect(owed).toMatchObject({ owed: 4640_00, ages: { not_due: 3460_00, d1_30: 1180_00 } });
    as(FULL, { branches: base.branches.slice(0, 1) });
    expect(await states("partial")).toEqual([]);
    expect(await queries.getSupplierBill(partialId)).toBeNull();
    expect((await queries.payableTo(supplierId))!.bills.map((b) => b.supplierBillNo)).toEqual([overdue, dueToday, unpaid]);
  });

  it("shows a bill with its differences, payments and the credit it can use", async () => {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `F-${seq}`, name: "Oil filter", sellingPrice: 900_00, taxRate: 1800 }).returning({ id: schema.part.id });
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: mainId, partId: p!.id, userId }, { quantity: "3", reason: "purchase_receipt", unitCost: 480_00, refType: "supplier", refId: supplierId }));
    const [got] = await actions.unbilledAction(supplierId, mainId);
    expect(got).toMatchObject({ source: "stockMovementId", quantity: "3", unitCost: 480_00, name: "Oil filter" });
    const id = await enter({ lines: [{ stockMovementId: got!.id, description: "Oil filter", quantity: "4", unitCost: "500", taxRate: "1800" }] });
    expect(await actions.unbilledAction(supplierId, mainId)).toEqual([]);
    const [ret] = await db.insert(schema.supplierReturn).values({ garageId, branchId: mainId, supplierId, number: `SR-${seq}`, reason: "damaged", stockMoved: false, total: 300_00 }).returning({ id: schema.supplierReturn.id });
    const paid = await pay(id, "1000");
    expect(await actions.applyCreditAction({ returnId: ret!.id, billId: id, amount: 300_00 })).toMatchObject({ ok: true });
    const data = (await queries.getSupplierBill(id))!;
    expect(data).toMatchObject({ state: "partial", owed: 1060_00, lines: [{ partNumber: expect.any(String), difference: { expected: "3", quantity: "1", price: 20_00 } }], payments: [{ amount: 1000_00, cancelled: false }], credits: [{ amount: 300_00 }], creditsLeft: [] });
    expect(await actions.cancelPaymentAction(paid.ok ? paid.data.id : "", "Wrong account")).toMatchObject({ ok: true });
    expect((await queries.listSupplierPayments(params, { supplier: supplierId })).rows).toMatchObject([{ cancelled: true, cancelReason: "Wrong account", bills: [{ id }] }]);
    expect(await actions.removeCreditAction({ returnId: ret!.id, billId: id })).toMatchObject({ ok: true });
    expect((await queries.getSupplierBill(id))!).toMatchObject({ owed: 2360_00, creditsLeft: [{ left: 300_00 }] });
  });

  it("warns about overdue bills, for people who can see supplier bills", async () => {
    const { loadBusinessAlerts } = await import("@bms-carvolf/core/features/notifications/alerts");
    const [b] = await db.insert(schema.branch).values({ garageId, code: `A${seq}`, name: "Alert" }).returning({ id: schema.branch.id });
    const branches = [...base.branches, { id: b!.id, name: "Alert", code: "A", isPrimary: false, products: ["inventory"] }];
    as(FULL, { branches });
    const alert = async (rights: string[]) => (await loadBusinessAlerts({ garageId, branchId: b!.id, access: { modules: ["supplier_bills"], permissions: { supplier_bills: rights } } as never }, db)).find((a) => a.key === "supplier_bills_overdue");
    await enter({ branchId: b!.id, billDate: addDays(today, -15) }); // due today
    expect(await alert(["view"])).toBeUndefined();
    const late = await enter({ branchId: b!.id, billDate: addDays(today, -16) });
    expect(await alert(["view"])).toMatchObject({ severity: "warning", title: "1 supplier bill overdue", body: "₹1,180.00 to pay.", items: [{ href: `/supplier-bills/${late}`, detail: expect.stringMatching(/1 day overdue$/) }] });
    expect(await alert([])).toBeUndefined();
    await pay(late, "1180");
    expect(await alert(["view"])).toBeUndefined();
  });

  it("downloads the list and what is owed, for those with the export right", async () => {
    await enter({ supplierBillNo: `=CMD-${seq}`, billDate: addDays(today, -20) });
    const bills = await import("@/app/(garage)/supplier-bills/export/route");
    const owed = await import("@/app/(garage)/supplier-bills/owed/export/route");
    const get = (q: string) => bills.GET(new Request(`http://localhost/supplier-bills/export?${q}`));
    const csv = await (await get(`supplier=${supplierId}&status=overdue`)).text();
    expect(csv).toContain("Supplier Bill No.");
    expect(csv).toContain("1180.00");
    expect(csv).not.toMatch(/(^|,)"?=CMD/m); // a spreadsheet must not run it
    expect(await (await owed.GET(new Request("http://localhost/supplier-bills/owed/export"))).text()).toMatch(/Over 90 Days/);
    as(["view"]);
    expect((await get("")).status).toBe(403);
  });

  it("gives existing garages the module with Inventory, and the rights to two roles only", async () => {
    const file = path.resolve(__dirname, "../../../../packages/database/drizzle/0064_supplier_bills_module.sql");
    const steps = readFileSync(file, "utf8").split("--> statement-breakpoint");
    class Undo extends Error {}
    await db
      .transaction(async (tx) => {
        const plans = await tx.insert(schema.plan).values([1, 2].map((n) => ({ code: `sbs-${stamp}-${n}`, name: `Plan ${n}` })) as never).returning({ id: schema.plan.id });
        await tx.insert(schema.planModule).values([{ planId: plans[0]!.id, moduleKey: "inventory" }, { planId: plans[1]!.id, moduleKey: "invoices" }]);
        await tx.insert(schema.garageModuleOverride).values({ garageId, moduleKey: "inventory", enabled: false });
        const role = (key: string, isSystem: boolean, permissions = {}) => ({ garageId, key, name: key, isSystem, permissions });
        await tx.insert(schema.role).values([role("garage_admin", true, { inventory: ["view"] }), role("inventory_manager", true), role("manager", true, { inventory: ["view"] }), role("custom", false)]);
        for (let twice = 0; twice < 2; twice++) for (const s of steps) await tx.execute(sql.raw(s));
        const mods = await tx.select().from(schema.planModule).where(and(inArray(schema.planModule.planId, plans.map((p) => p.id)), eq(schema.planModule.moduleKey, "supplier_bills")));
        expect(mods.map((m) => m.planId)).toEqual([plans[0]!.id]);
        const overrides = await tx.select().from(schema.garageModuleOverride).where(and(eq(schema.garageModuleOverride.garageId, garageId), eq(schema.garageModuleOverride.moduleKey, "supplier_bills")));
        expect(overrides).toMatchObject([{ enabled: false }]);
        const roles = Object.fromEntries((await tx.select().from(schema.role).where(eq(schema.role.garageId, garageId))).map((r) => [r.key, r.permissions]));
        const { roleTemplate } = await import("@bms-carvolf/config/role-templates");
        expect(roles.garage_admin).toEqual({ inventory: ["view"], supplier_bills: roleTemplate("garage_admin")!.permissions.supplier_bills });
        expect(roles.inventory_manager!.supplier_bills!.sort()).toEqual([...roleTemplate("inventory_manager")!.permissions.supplier_bills!].sort());
        expect([roles.manager, roles.custom]).toEqual([{ inventory: ["view"] }, {}]);
        throw new Undo();
      })
      .catch((err: unknown) => {
        if (!(err instanceof Undo)) throw err;
      });
  });
});
