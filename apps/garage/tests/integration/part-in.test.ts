import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/* Inventory → Part In: recording parts received without a PO, and the stock-in log. */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right: string) => {
    const c = auth.ctx as { access: { permissions: Record<string, string[]> } };
    if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return { ForbiddenError, assertCan: check, requireModule: (m: string) => check(m, "view") };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined }));

describe.skipIf(!url)("part in (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `pin-${stamp}`;
  let garageId = "";
  let otherGarageId = "";
  let branchId = "";
  let oilId = "";
  let padsId = "";
  let supplierId = "";
  let otherSupplierId = "";
  const ctx = (rights: string[]) => ({
    user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
    garage: { id: garageId, name: "Part In Garage", code: `PIN${stamp}`, status: "active" },
    staff: { id: "00000000-0000-7000-8000-000000000002", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
    branch: { id: branchId, name: "Main", code: "M1" },
    branches: [],
    access: { modules: ["inventory"], permissions: { inventory: rights } },
    support: false,
    supportGrant: null,
    platform: null,
  });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `PIN${stamp}`, name: "Part In Garage" }).returning();
    const [o] = await db.insert(schema.garage).values({ code: `PIO${stamp}`, name: "Other Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (the Parts Catalogue's Track Inventory switch on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    otherGarageId = o!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "M1", name: "Main" }).returning();
    branchId = b!.id;
    const [oil, pads] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, purchasePrice: 400_00, taxRate: 1800 },
        { garageId, partNumber: "BP-1", name: "Brake pads", sellingPrice: 1450_00, taxRate: 2800 },
      ])
      .returning();
    oilId = oil!.id;
    padsId = pads!.id;
    const [s] = await db.insert(schema.supplier).values({ garageId, name: "City Spares" }).returning();
    const [os] = await db.insert(schema.supplier).values({ garageId: otherGarageId, name: "Elsewhere Spares" }).returning();
    supplierId = s!.id;
    otherSupplierId = os!.id;
  });

  afterAll(async () => {
    for (const id of [garageId, otherGarageId].filter(Boolean)) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, id));
      await db.delete(schema.stockLevel).where(eq(schema.stockLevel.garageId, id));
      await db.delete(schema.garage).where(eq(schema.garage.id, id));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("needs the inventory Edit right", async () => {
    auth.ctx = ctx(["view"]);
    const { recordPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/actions");
    expect((await recordPartIn({ lines: [{ partId: oilId, quantity: "1" }] })).ok).toBe(false);
  });

  it("adds stock for each line, linked to the supplier and bill, and lists it", async () => {
    auth.ctx = ctx(["view", "edit"]);
    const { recordPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/actions");
    const r = await recordPartIn({
      supplierId,
      billNo: "1042",
      lines: [
        { partId: oilId, quantity: "4.5", unitCost: "410" },
        { partId: padsId, quantity: "2" },
      ],
    });
    expect(r).toMatchObject({ ok: true, data: { count: 2 } });

    const [lvl] = await db.select().from(schema.stockLevel).where(and(eq(schema.stockLevel.partId, oilId), eq(schema.stockLevel.branchId, branchId)));
    expect(Number(lvl!.onHand)).toBe(4.5);

    const { listPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/queries");
    const { rows, total } = await listPartIn({ page: 1, size: 25 }, {});
    expect(total).toBe(2);
    const oil = rows.find((x) => x.partId === oilId)!;
    expect(oil).toMatchObject({ reason: "purchase_receipt", unitCost: 410_00, value: 1845_00, supplierName: "City Spares", note: "Bill 1042" });
    expect(rows.find((x) => x.partId === padsId)!.value).toBeNull();
    expect((await listPartIn({ page: 1, size: 25 }, { q: "1042" })).total).toBe(2);
    expect((await listPartIn({ page: 1, size: 25 }, { reason: "opening" })).total).toBe(0);
  });

  it("refuses another garage's supplier and nonsense quantities", async () => {
    auth.ctx = ctx(["view", "edit"]);
    const { recordPartIn } = await import("@bms-carvolf/core/features/inventory/part-in/actions");
    const foreign = await recordPartIn({ supplierId: otherSupplierId, lines: [{ partId: oilId, quantity: "1" }] });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.fieldErrors?.supplierId?.[0]).toMatch(/no longer exists/);
    const zero = await recordPartIn({ lines: [{ partId: oilId, quantity: "0" }] });
    expect(zero.ok).toBe(false);
  });
});
