import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { checkInVehicle } from "@bms-carvolf/core/features/jobs/service";
import { addWorkOrderLines, createWorkOrder, syncWorkOrderLines, type PricedLineDraft } from "@bms-carvolf/core/features/job-sheets/service";
import { issueDraftInvoice, saveInvoiceDraft, voidAndRestock } from "@bms-carvolf/core/features/invoices/drafts";
import { setBranchProducts } from "@bms-carvolf/core/features/products/service";
import { adjustStock } from "@bms-carvolf/core/server/inventory/stock";
import type { GarageContext } from "@bms-carvolf/core/server/auth/session";

/*
 * A business has Inventory but one branch is set not to use it. That branch keeps no stock and raises
 * no orders, so a catalogue part there is billed like an outside part instead of failing on the
 * database's product line check.
 */
const url = process.env.TEST_DATABASE_URL;
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({ ForbiddenError: class extends Error {}, requireModule: async () => h.ctx, assertCan: async () => h.ctx }));
vi.mock("next/cache", () => ({ updateTag: () => {}, revalidateTag: () => {}, revalidatePath: () => {}, cacheTag: () => {}, cacheLife: () => {} }));

describe.skipIf(!url).each([true, false])("a branch without Inventory, stock counted: %s (integration)", (trackQuantity) => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = `${Date.now().toString().slice(-7)}${trackQuantity ? 1 : 0}`;
  const userId = `bwi-${stamp}`;
  const id = { g: "", main: "", wash: "", c: "", v: "", state: "", oil: "", filterA: "", filterB: "" };
  const ctx = () => ({
    user: { id: userId, name: "Asha Verma", email: `${userId}@example.test` },
    garage: { id: id.g, name: "Two Branches", code: `BW${stamp}`, status: "active" },
    staff: { id: "", name: "Asha", roleKey: "garage_admin", roleName: "Garage Admin" },
    branch: { id: id.wash }, branches: [{ id: id.main }, { id: id.wash }], support: false,
  }) as unknown as GarageContext;
  const line = (partId: string | null, description: string, quantity = "1"): PricedLineDraft => ({ kind: "part", partId, description, quantity, unitPrice: 500_00, taxRate: 1800 });
  const card = async (branchId: string, lines: PricedLineDraft[]) =>
    db.transaction(async (tx) => {
      const visit = await checkInVehicle(tx, ctx(), { branchId, customerId: id.c, vehicleId: id.v, source: "walk_in", complaint: "", odometerIn: 100, allowSecondOpenJob: true });
      return createWorkOrder(tx, ctx(), { jobId: visit.id, source: "manual", tasks: [], lines });
    });
  const linesOf = async (wo: string) =>
    (await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo)).orderBy(schema.workOrderLine.sortOrder)).map((l) => ({ partId: l.partId, text: l.description, q: Number(l.quantity), hsn: l.hsnSac, unit: l.unit, held: l.availability, total: l.total }));
  const orders = () => db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, id.g));
  const movements = () => db.select().from(schema.stockMovement).where(eq(schema.stockMovement.garageId, id.g));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Asha Verma", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `BW${stamp}`, name: "Two Branches", status: "active" }).returning();
    id.g = g!.id;
    await db.insert(schema.garageSetting).values({ garageId: id.g, key: "inventory", value: { trackQuantity } });
    const [st] = await db.select({ id: schema.state.id }).from(schema.state).limit(1);
    id.state = st?.id ?? (await db.insert(schema.state).values({ name: `Test State ${stamp}`, code: "ZZ", gstCode: "99" }).returning())[0]!.id;
    const [a, b] = await db.insert(schema.branch).values([{ garageId: id.g, code: "MAIN", name: "Workshop", stateId: id.state }, { garageId: id.g, code: "T2", name: "Wash Bay", stateId: id.state }]).returning();
    id.main = a!.id;
    id.wash = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId: id.g, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    id.c = c!.id;
    const [v] = await db.insert(schema.vehicle).values({ garageId: id.g, customerId: id.c, make: "Maruti", model: "Swift", registrationNo: "MH 12 BW 0001", registrationKey: "MH12BW0001", qrToken: `bwi-${stamp}` }).returning();
    id.v = v!.id;
    const p = await db
      .insert(schema.part)
      .values([
        { garageId: id.g, partNumber: "OIL-1", name: "Engine Oil", unit: "litre", hsnCode: "2710", sellingPrice: 500_00 },
        { garageId: id.g, partNumber: "OF-A", name: "Oil Filter", sellingPrice: 300_00 },
        { garageId: id.g, partNumber: "OF-B", name: "Oil Filter", sellingPrice: 350_00 },
      ])
      .returning();
    [id.oil, id.filterA, id.filterB] = p.map((x) => x.id) as [string, string, string];
    h.ctx = ctx();
    await db.transaction((tx) => setBranchProducts(tx, ctx(), { branchId: id.wash, products: ["garage"] }));
    if (trackQuantity) await db.transaction((tx) => adjustStock(tx, { garageId: id.g, branchId: id.main, partId: id.oil, userId }, { quantity: "10", reason: "opening" }));
  });

  afterAll(async () => {
    await db.delete(schema.invoice).where(eq(schema.invoice.garageId, id.g));
    await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, id.g));
    await db.delete(schema.job).where(eq(schema.job.garageId, id.g));
    await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, id.g));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id.g));
    await db.delete(schema.garage).where(eq(schema.garage.id, id.g));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("bills a catalogue part on a job card without holding stock or raising an order", async () => {
    const wo = await card(id.wash, [line(id.oil, "Engine Oil", "2")]);
    expect(await linesOf(wo.id)).toEqual([{ partId: null, text: "Engine Oil (OIL-1)", q: 2, hsn: "2710", unit: "litre", held: null, total: 1180_00 }]);
    expect(wo.pending).toBe(0);
    await db.transaction((tx) => addWorkOrderLines(tx, ctx(), wo.id, { lines: [line(id.filterA, "Oil Filter")] }));
    expect((await linesOf(wo.id)).map((l) => l.partId)).toEqual([null, null]);
    expect(await orders()).toHaveLength(0);
  });

  it("follows an approved estimate, keeping two parts of the same name apart", async () => {
    const wo = await card(id.wash, [line(id.filterA, "Oil Filter"), line(id.filterB, "Oil Filter", "3")]);
    const first = await linesOf(wo.id);
    expect(first.map((l) => [l.text, l.q])).toEqual([["Oil Filter (OF-A)", 1], ["Oil Filter (OF-B)", 3]]);
    await db.transaction((tx) => syncWorkOrderLines(tx, ctx(), wo.id, [line(id.filterA, "Oil Filter", "2"), line(id.filterB, "Oil Filter", "3")]));
    expect((await linesOf(wo.id)).map((l) => [l.text, l.q])).toEqual([["Oil Filter (OF-A)", 2], ["Oil Filter (OF-B)", 3]]);
  });

  it("sells a part over the counter, and voids it, without moving stock", async () => {
    const before = (await movements()).length;
    const sale = { customerId: id.c, vehicleId: null, customerGstin: null, placeOfSupplyStateId: id.state, withGst: true, dueDate: null, notes: null, terms: null };
    const item = (partId: string, description: string) => ({ kind: "part" as const, garageServiceId: null, partId, description, hsnSac: null, quantity: "1", unit: "nos", unitPrice: 500_00, discount: 0, taxRate: 1800 });
    const draft = await db.transaction((tx) => saveInvoiceDraft(tx, ctx(), { branchId: id.wash }, { ...sale, lines: [item(id.oil, "Engine Oil")] as never }));
    await db.transaction((tx) => issueDraftInvoice(tx, ctx(), draft.id));
    await db.transaction((tx) => voidAndRestock(tx, ctx(), draft.id, "Billed twice"));
    expect(await movements()).toHaveLength(before);
  });

  it("changes nothing at the branch that uses Inventory", async () => {
    const wo = await card(id.main, [line(id.oil, "Engine Oil", "2")]);
    expect((await linesOf(wo.id))[0]).toMatchObject({ partId: id.oil, text: "Engine Oil" });
    expect((await orders()).map((o) => o.branchId)).toEqual([id.main]);
  });
});
