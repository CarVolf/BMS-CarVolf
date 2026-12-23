import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Parts Catalogue → Delete: a part with history (stock movements, purchase orders, document lines)
 * is archived and keeps that history; a part that never moved is deleted for good. One at a time,
 * selected, or every part matching the list's filters. Archived parts can be restored.
 */

const url = process.env.TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const can = async (module: string, right: string) => {
    const c = h.ctx as { access?: { permissions: Record<string, string[]> } };
    if (!c?.access?.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return { ForbiddenError, assertCan: can, requireModule: (m: string) => can(m, "view") };
});
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

describe.skipIf(!url)("parts delete and archive (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36).toUpperCase();
  const userId = `pdel-test-${stamp}`;
  let garageId = "";
  let otherGarageId = "";
  let branchId = "";
  let poId = "";
  const ids: Record<string, string> = {};

  let actions: typeof import("@bms-carvolf/core/features/inventory/parts/actions");
  let queries: typeof import("@bms-carvolf/core/features/inventory/parts/queries");

  const asGarage = (rights: string[]) => {
    h.ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Garage", code: "G", status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000002", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
      branch: { id: branchId, name: "Main", code: "M1" },
      branches: [],
      access: { modules: ["inventory"], permissions: { inventory: rights } },
      platform: null,
    };
  };
  /** live: in the catalogue; archived: hidden but kept; gone: deleted for good. */
  const state = async (keys: string[]) => {
    const rows = await db.select({ id: schema.part.id, deletedAt: schema.part.deletedAt }).from(schema.part).where(inArray(schema.part.id, keys.map((k) => ids[k]!)));
    return Object.fromEntries(
      keys.map((k) => {
        const r = rows.find((x) => x.id === ids[k]);
        return [k, !r ? "gone" : r.deletedAt ? "archived" : "live"];
      }),
    );
  };
  const logged = async (action: "archive" | "delete" | "restore", key: string) =>
    db
      .select({ before: schema.activityLog.before })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.action, action), eq(schema.activityLog.entityId, ids[key]!)));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Store Keeper", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `PD${stamp}`, name: "Delete Garage" }).returning();
    const [o] = await db.insert(schema.garage).values({ code: `PE${stamp}`, name: "Other Garage" }).returning();
    garageId = g!.id;
    otherGarageId = o!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "M1", name: "Main" }).returning();
    branchId = b!.id;
    const part = (gid: string, key: string, brand: string) =>
      db
        .insert(schema.part)
        .values({ garageId: gid, partNumber: `ZZ-${key}-${stamp}`, name: `ZZ ${key} ${stamp}`, brand, sellingPrice: 10000 })
        .returning({ id: schema.part.id })
        .then(([r]) => (ids[key] = r!.id));
    for (const [key, brand] of [["A", "Bosch"], ["B", "Bosch"], ["C", "Bosch"], ["D", "Denso"], ["E", "Lumax"], ["F", "Bosch"], ["G", "Bosch"]] as const) await part(garageId, key, brand);
    await part(otherGarageId, "X", "Bosch");
    // A has stock history and sits on a purchase order with D.
    await db.insert(schema.stockLevel).values({ garageId, partId: ids.A!, branchId, onHand: "3" });
    await db.insert(schema.stockMovement).values({ garageId, branchId, partId: ids.A!, quantity: "3", reason: "opening" });
    const [s] = await db.insert(schema.supplier).values({ garageId, name: "Pune Auto Spares" }).returning();
    const [po] = await db
      .insert(schema.purchaseOrder)
      .values({ garageId, branchId, supplierId: s!.id, number: `PO-${stamp}`, subtotal: 30000, taxTotal: 5400, total: 35400 })
      .returning();
    poId = po!.id;
    await db.insert(schema.purchaseOrderLine).values([
      { purchaseOrderId: poId, partId: ids.A!, quantityOrdered: "2", unitCost: 10000, taxRate: 1800 },
      { purchaseOrderId: poId, partId: ids.D!, quantityOrdered: "1", unitCost: 10000, taxRate: 1800 },
    ]);
    // C has stock reserved for an open job card: it can't be deleted.
    await db.insert(schema.stockLevel).values({ garageId, partId: ids.C!, branchId, onHand: "4", reserved: "1" });
    // E is on an open job card, waiting for stock (nothing reserved yet): it can't be deleted.
    // G was issued on a delivered job card: no ledger row (the garage doesn't count stock), but history all the same.
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ritu Mittal", phone: "+919836232582" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Kia", model: "Seltos", registrationNo: "RJ-14-LN-1352", registrationKey: `RJ14LN${stamp}`, qrToken: `qr-pd-${stamp}` })
      .returning();
    const [job] = await db.insert(schema.job).values({ garageId, branchId, jobNumber: `PD_${stamp}_1`, customerId: c!.id, vehicleId: v!.id }).returning();
    const [wo] = await db.insert(schema.workOrder).values({ garageId, jobId: job!.id, number: `PD_${stamp}_1`, status: "awaiting_parts" }).returning();
    const [job2] = await db.insert(schema.job).values({ garageId, branchId, jobNumber: `PD_${stamp}_2`, customerId: c!.id, vehicleId: v!.id }).returning();
    const [done] = await db.insert(schema.workOrder).values({ garageId, jobId: job2!.id, number: `PD_${stamp}_2`, status: "delivered" }).returning();
    const line = { kind: "part" as const, unitPrice: 50000, taxableAmount: 50000, total: 50000 };
    await db.insert(schema.workOrderLine).values([
      { ...line, workOrderId: wo!.id, partId: ids.E!, description: "Headlamp bulb", availability: "pending" },
      { ...line, workOrderId: done!.id, partId: ids.G!, description: "Wiper blade", availability: "issued" },
    ]);
    actions = await import("@bms-carvolf/core/features/inventory/parts/actions");
    queries = await import("@bms-carvolf/core/features/inventory/parts/queries");
  });

  afterAll(async () => {
    for (const id of [garageId, otherGarageId].filter(Boolean)) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, id));
      await db.delete(schema.job).where(eq(schema.job.garageId, id));
      await db.delete(schema.vehicle).where(eq(schema.vehicle.garageId, id));
      await db.delete(schema.customer).where(eq(schema.customer.garageId, id));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, id));
      await db.delete(schema.part).where(eq(schema.part.garageId, id));
      await db.delete(schema.garage).where(eq(schema.garage.id, id));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("refuses without the delete right", async () => {
    asGarage(["view", "edit"]);
    expect((await actions.deleteParts({ ids: [ids.A!] })).ok).toBe(false);
    expect((await actions.previewPartRemoval({ ids: [ids.A!] })).ok).toBe(false);
    expect((await actions.restoreParts({ ids: [ids.A!] })).ok).toBe(false);
    expect(await state(["A"])).toEqual({ A: "live" });
  });

  it("previews which parts are archived, deleted and kept, changing nothing", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.previewPartRemoval({ ids: [ids.A!, ids.B!, ids.C!, ids.E!, ids.G!, ids.X!] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.archive).toMatchObject({ count: 2, stocked: 1 });
    expect(r.data.archive.names.map((p) => p.id).sort()).toEqual([ids.A, ids.G].sort());
    expect(r.data.remove).toMatchObject({ count: 1, names: [{ id: ids.B }] });
    expect(r.data.kept.count).toBe(2);
    expect(await state(["A", "B", "C", "E", "G", "X"])).toEqual({ A: "live", B: "live", C: "live", E: "live", G: "live", X: "live" });
  });

  it("archives a part with history and keeps its ledger, purchase order lines and totals", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.deletePart(ids.A!);
    expect(r).toMatchObject({ ok: true, data: { archived: true } });
    expect(await state(["A"])).toEqual({ A: "archived" });
    expect(await db.select().from(schema.stockMovement).where(eq(schema.stockMovement.partId, ids.A!))).toHaveLength(1);
    expect(await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, ids.A!))).toHaveLength(1);
    const lines = await db.select({ partId: schema.purchaseOrderLine.partId }).from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, poId));
    expect(lines.map((l) => l.partId).sort()).toEqual([ids.A, ids.D].sort());
    const [po] = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, poId));
    expect(po).toMatchObject({ subtotal: 30000, taxTotal: 5400, total: 35400, rowVersion: 0 });
    expect(await logged("archive", "A")).toHaveLength(1);
  });

  it("hides archived parts from the catalogue and shows them in the Archived view", async () => {
    const live = await queries.matchingPartIds(garageId, branchId, stamp, {}, 100);
    const archived = await queries.matchingPartIds(garageId, branchId, stamp, { archived: true }, 100);
    expect(live).not.toContain(ids.A);
    expect(archived).toEqual([ids.A]);
  });

  it("deletes a part that never moved for good, keeping its row in the activity log", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.deletePart(ids.B!);
    expect(r).toMatchObject({ ok: true, data: { archived: false } });
    expect(await state(["B"])).toEqual({ B: "gone" });
    const [entry] = await logged("delete", "B");
    expect(entry?.before).toMatchObject({ partNumber: `ZZ-B-${stamp}`, brand: "Bosch" });
  });

  it("keeps parts on open job cards and ignores another garage's", async () => {
    asGarage(["view", "delete"]);
    const e = await actions.deletePart(ids.E!);
    expect(e.ok).toBe(false);
    expect(e.message).toContain("open job cards");
    expect((await actions.deletePart(ids.C!)).ok).toBe(false);
    const r = await actions.deleteParts({ ids: [ids.C!, ids.X!] });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("1 part kept");
    expect(await state(["C", "E", "X"])).toEqual({ C: "live", E: "live", X: "live" });
  });

  it("archives or deletes every part matching the search and filters", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.deleteParts({ matching: { q: stamp, brand: "Bosch", stock: "not-a-filter" } });
    expect(r.ok).toBe(true);
    // Live Bosch parts: C is reserved, F never moved, G was issued on a job card.
    if (r.ok) expect(r.data).toEqual({ deleted: 2, archived: 1, kept: 1 });
    expect(r.message).toBe("Archived 1 part and deleted 1 part. 1 part kept: it is on open job cards. Issue it or remove it from those job cards first.");
    expect(await state(["C", "D", "F", "G", "X"])).toEqual({ C: "live", D: "live", F: "gone", G: "archived", X: "live" });
  });

  it("restores an archived part", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.restoreParts({ ids: [ids.A!] });
    expect(r).toMatchObject({ ok: true, data: { restored: 1, blocked: 0 } });
    expect(await state(["A"])).toEqual({ A: "live" });
    const [row] = await db.select({ isActive: schema.part.isActive }).from(schema.part).where(eq(schema.part.id, ids.A!));
    expect(row?.isActive).toBe(true);
    expect(await logged("restore", "A")).toHaveLength(1);
  });

  it("keeps a part archived when another live part has taken its number", async () => {
    asGarage(["view", "delete"]);
    expect((await actions.deletePart(ids.D!)).ok).toBe(true);
    expect(await state(["D"])).toEqual({ D: "archived" });
    await db.insert(schema.part).values({ garageId, partNumber: `zz-d-${stamp}`, name: `ZZ D2 ${stamp}`, sellingPrice: 10000 });
    const r = await actions.restoreParts({ ids: [ids.D!] });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("another part now uses that part number");
    expect(await state(["D"])).toEqual({ D: "archived" });
  });

  it("says so when the parts are already gone, and rejects an empty selection", async () => {
    asGarage(["view", "delete"]);
    const r = await actions.deleteParts({ ids: [ids.F!] });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("already deleted");
    expect((await actions.deleteParts({ ids: [] })).ok).toBe(false);
    expect((await actions.restoreParts({ ids: [ids.C!] })).message).toContain("no longer archived");
  });

  it("says the part was just used when something the check doesn't know points at it", async () => {
    asGarage(["view", "delete"]);
    // Stands in for a document line added between the check and the delete.
    const table = `part_race_${stamp.toLowerCase()}`;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: `RACE-${stamp}`, name: "Fog lamp", sellingPrice: 10000 }).returning();
    ids.R = p!.id;
    await db.execute(sql.raw(`create table "${table}" (part_id uuid references part(id) on delete restrict)`));
    try {
      await db.execute(sql.raw(`insert into "${table}" values ('${ids.R}')`));
      const refusal = { ok: false, message: "A part was just used on a document or stock movement. Nothing was deleted. Refresh and try again." };
      expect(await actions.deletePart(ids.R)).toEqual(refusal);
      expect(await actions.deleteParts({ ids: [ids.R] })).toEqual(refusal);
      expect(await state(["R"])).toEqual({ R: "live" });
    } finally {
      await db.execute(sql.raw(`drop table "${table}"`));
    }
  });
});
