import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/* A service's parts on a job card: the garage's own choice, else an in-stock part of each Service Master type. */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      const c = auth.ctx as { access: { permissions: Record<string, string[]> } };
      if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
      return c;
    },
  };
});

describe.skipIf(!url)("service parts (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `sp-${stamp}`;
  const T = (s: string) => `ZZ ${s} ${stamp}`;
  let garageId = "";
  let branchId = "";
  let serviceId = "";
  let masterId = "";
  const ids = { oilType: "", filterType: "", coolantType: "", oilA: "", oilB: "", filter: "", oilTypeRow: "", filterTypeRow: "" };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Owner", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `SP${stamp}`, name: "Service Parts Garage", status: "active" }).returning();
    garageId = g!.id;
    // These tests count stock (the Parts Catalogue's Track Inventory switch on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "B1", name: "Main" }).returning();
    branchId = b!.id;
    const types = await db.insert(schema.partCategoryMaster).values([{ name: T("Engine Oil") }, { name: T("Oil Filter") }, { name: T("Coolant") }]).returning();
    [ids.oilType, ids.filterType, ids.coolantType] = types.map((t) => t.id) as [string, string, string];
    const [cat] = await db.insert(schema.serviceCategory).values({ name: T("Mechanical") }).returning();
    const [m] = await db.insert(schema.serviceMaster).values({ categoryId: cat!.id, name: T("Oil Change"), defaultPrice: 499_00, defaultMinutes: 60 }).returning();
    masterId = m!.id;
    const rows = await db
      .insert(schema.serviceMasterPart)
      .values([
        { serviceId: masterId, partCategoryId: ids.oilType, quantity: "4", sortOrder: 0 },
        { serviceId: masterId, partCategoryId: ids.filterType, quantity: "1", sortOrder: 1 },
        { serviceId: masterId, partCategoryId: ids.coolantType, quantity: "1", sortOrder: 2 },
      ])
      .returning();
    [ids.oilTypeRow, ids.filterTypeRow] = rows.map((r) => r.id) as [string, string];
    const [svc] = await db.insert(schema.garageService).values({ garageId, serviceMasterId: masterId, name: "Oil Change", price: 499_00, minutes: 60 }).returning();
    serviceId = svc!.id;
    const parts = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "EO-A", name: "Engine Oil A (out of stock)", unit: "litre", categoryId: ids.oilType, sellingPrice: 500_00 },
        { garageId, partNumber: "EO-B", name: "Engine Oil B", unit: "litre", categoryId: ids.oilType, sellingPrice: 550_00 },
        { garageId, partNumber: "OF-1", name: "Oil Filter Swift", categoryId: ids.filterType, sellingPrice: 250_00 },
      ])
      .returning();
    [ids.oilA, ids.oilB, ids.filter] = parts.map((p) => p.id) as [string, string, string];
    await db.insert(schema.stockLevel).values([{ garageId, branchId, partId: ids.oilB, onHand: "10" }]);
    auth.ctx = {
      user: { id: userId, name: "Owner", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000003", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
      access: { modules: ["settings"], permissions: { settings: ["view", "edit", "settings"] } },
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.serviceMaster).where(eq(schema.serviceMaster.id, masterId));
    await db.delete(schema.serviceCategory).where(eq(schema.serviceCategory.name, T("Mechanical")));
    await db.delete(schema.partCategoryMaster).where(inArray(schema.partCategoryMaster.id, [ids.oilType, ids.filterType, ids.coolantType]));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  const resolve = async () => {
    const { resolveServiceParts } = await import("@bms-carvolf/core/features/service-parts/resolve");
    return (await resolveServiceParts(db, garageId, branchId, [serviceId])).get(serviceId)!;
  };

  it("suggests an in-stock part for each Service Master type and reports types with no part", async () => {
    const r = await resolve();
    expect(r.parts.map((p) => [p.name, p.quantity, p.source])).toEqual([
      ["Engine Oil B", "4.000", "suggested"], // in stock beats the alphabetically first one
      ["Oil Filter Swift", "1.000", "suggested"], // nothing in stock: any part of that type
    ]);
    expect(r.missing.map((m) => m.typeName)).toEqual([T("Coolant")]);
  });

  it("uses the garage's own parts when set, and its extra parts", async () => {
    const { saveServiceParts } = await import("@bms-carvolf/core/features/service-parts/actions");
    expect(await saveServiceParts(serviceId, { rows: [{ partId: ids.oilA, quantity: "3.5", masterPartId: ids.oilTypeRow }, { partId: ids.filter, quantity: "1", masterPartId: null }] })).toMatchObject({ ok: true });
    const r = await resolve();
    expect(r.parts.map((p) => [p.name, p.quantity, p.source])).toEqual([
      ["Engine Oil A (out of stock)", "3.500", "garage"], // the garage's choice, even out of stock
      ["Oil Filter Swift", "1.000", "garage"], // its own part
    ]);
    // Its own filter covers the Oil Filter type: nothing more suggested, nothing reported.
    expect(r.missing.map((m) => m.typeName)).toEqual([T("Coolant")]);

    // Validation: duplicates, a type left on automatic is fine, someone else's type isn't.
    expect(await saveServiceParts(serviceId, { rows: [{ partId: ids.oilA, quantity: "1", masterPartId: null }, { partId: ids.oilA, quantity: "1", masterPartId: null }] })).toMatchObject({ ok: false });
    expect(await saveServiceParts(serviceId, { rows: [{ partId: "", quantity: "4", masterPartId: ids.oilTypeRow }] })).toMatchObject({ ok: true });
    expect(await db.select().from(schema.garageServicePart).where(eq(schema.garageServicePart.garageServiceId, serviceId))).toHaveLength(0);
    const trail = await db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "garage_service"));
    expect(trail.filter((t) => t.garageId === garageId).length).toBeGreaterThanOrEqual(2);
  });

  it("refuses people without the Settings configure right", async () => {
    const { saveServiceParts } = await import("@bms-carvolf/core/features/service-parts/actions");
    const saved = auth.ctx;
    auth.ctx = { ...(saved as object), access: { modules: ["settings"], permissions: { settings: ["view", "edit"] } } };
    expect(await saveServiceParts(serviceId, { rows: [] })).toMatchObject({ ok: false });
    auth.ctx = saved;
  });
});
