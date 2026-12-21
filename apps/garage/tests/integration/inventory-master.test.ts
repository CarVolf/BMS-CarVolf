import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/* Inventory Master: Super Admins keep the shared catalogue; garages import copies of its items. */

const url = process.env.TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const platform = async (area?: string, opts: { superAdmin?: boolean } = {}) => {
    const c = h.ctx as { platform: { role: string; areas: string[] } | null };
    if (!c?.platform || (area && !c.platform.areas.includes(area))) throw new ForbiddenError("You don't have access to this.");
    if (opts.superAdmin && c.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
    return c;
  };
  const can = async (module: string, right: string) => {
    const c = h.ctx as { access?: { permissions: Record<string, string[]> } };
    if (!c?.access?.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return { ForbiddenError, assertPlatform: platform, requirePlatform: platform, assertCan: can, requireModule: (m: string) => can(m, "view") };
});
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

describe.skipIf(!url)("inventory master (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36).toUpperCase();
  const userId = `im-test-${stamp}`;
  const PN = (s: string) => `ZZ${stamp}-${s}`;
  let garageId = "";
  let otherGarageId = "";
  let freshGarageId = "";
  let categoryId = "";
  const numberedIds: string[] = [];
  let branchId = "";
  let makeId = "";
  let modelId = "";

  let console_: typeof import("@bms-carvolf/core/features/platform/masters/inventory-actions");
  let garage: typeof import("@bms-carvolf/core/features/inventory/parts/import-actions");

  const asAdmin = (role: "admin" | "super_admin" = "admin") => {
    h.ctx = { user: { id: userId, name: "Console Admin", email: `${userId}@example.test` }, platform: { role, areas: ["parts_master"] }, garage: null, staff: null };
  };
  const asGarage = (gid: string, rights = ["view", "create"]) => {
    h.ctx = {
      user: { id: userId, name: "Store Keeper", email: `${userId}@example.test` },
      garage: { id: gid, name: "Garage", code: "G", status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000002", name: "Store Keeper", roleKey: "store_keeper", roleName: "Store Keeper" },
      branch: { id: branchId, name: "Main", code: "M1" },
      branches: [],
      access: { modules: ["inventory"], permissions: { inventory: rights } },
      platform: null,
    };
  };
  const item = (s: string, over: Record<string, unknown> = {}) => ({
    partNumber: PN(s).toLowerCase(),
    name: `ZZ Item ${s} ${stamp}`,
    type: "part" as const,
    categoryId: "",
    brandId: "",
    unit: "nos" as const,
    hsnCode: "8708",
    taxRate: "1800",
    mrp: "2450",
    sellingPrice: "2100",
    isUniversal: false,
    modelIds: [modelId],
    isActive: true,
    description: "",
    ...over,
  });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Console Admin", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `IM${stamp}`, name: "Import Garage" }).returning();
    const [o] = await db.insert(schema.garage).values({ code: `IO${stamp}`, name: "Other Garage" }).returning();
    garageId = g!.id;
    otherGarageId = o!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "M1", name: "Main" }).returning();
    branchId = b!.id;
    const [mk] = await db.insert(schema.vehicleMake).values({ name: `ZZ Make ${stamp}` }).returning();
    makeId = mk!.id;
    const [cat] = await db.insert(schema.partCategoryMaster).values({ name: `Zq${stamp}`, hsnCode: "8708", defaultTaxRate: 1800 }).returning();
    categoryId = cat!.id;
    const [md] = await db.insert(schema.vehicleModel).values({ makeId, name: "Swift" }).returning();
    modelId = md!.id;
    console_ = await import("@bms-carvolf/core/features/platform/masters/inventory-actions");
    garage = await import("@bms-carvolf/core/features/inventory/parts/import-actions");
  });

  afterAll(async () => {
    for (const id of [garageId, otherGarageId, freshGarageId].filter(Boolean)) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id));
      await db.delete(schema.garage).where(eq(schema.garage.id, id));
    }
    await db.delete(schema.inventoryMaster).where(like(schema.inventoryMaster.partNumber, `ZZ${stamp}-%`));
    for (const id of numberedIds) await db.delete(schema.inventoryMaster).where(eq(schema.inventoryMaster.id, id));
    if (categoryId) await db.delete(schema.partCategoryMaster).where(eq(schema.partCategoryMaster.id, categoryId));
    if (makeId) {
      await db.delete(schema.vehicleModel).where(eq(schema.vehicleModel.makeId, makeId));
      await db.delete(schema.vehicleMake).where(eq(schema.vehicleMake.id, makeId));
    }
    await pool.end();
  });

  it("refuses console saves without the parts_master area", async () => {
    h.ctx = { user: { id: userId }, platform: { role: "admin", areas: ["locations"] } };
    const r = await console_.saveInventoryItem(null, item("NOAREA"));
    expect(r.ok).toBe(false);
  });

  it("saves an item with its fits, upper-cases the number and rejects a duplicate", async () => {
    asAdmin();
    const r = await console_.saveInventoryItem(null, item("PADS"));
    expect(r.ok).toBe(true);
    const id = r.ok ? r.data.id : "";
    const [row] = await db.select().from(schema.inventoryMaster).where(eq(schema.inventoryMaster.id, id));
    expect(row).toMatchObject({ partNumber: PN("PADS"), mrp: 245000, sellingPrice: 210000, taxRate: 1800 });
    const fits = await db.select().from(schema.inventoryMasterFit).where(eq(schema.inventoryMasterFit.itemId, id));
    expect(fits.map((f) => f.vehicleModelId)).toEqual([modelId]);

    const dup = await console_.saveInventoryItem(null, item("PADS", { name: "Another" }));
    expect(dup.ok).toBe(false);
    expect(!dup.ok && dup.fieldErrors?.partNumber).toBeTruthy();

    const bad = await console_.saveInventoryItem(null, item("BAD", { sellingPrice: "3000" }));
    expect(bad.ok).toBe(false);
  });

  it("imports active items into a garage as its own copy, once", async () => {
    asAdmin();
    const oil = await console_.saveInventoryItem(null, item("OIL", { isUniversal: true, modelIds: [], unit: "litre", sellingPrice: "", mrp: "650" }));
    const off = await console_.saveInventoryItem(null, item("OFF", { isActive: false }));
    const [pads] = await db.select().from(schema.inventoryMaster).where(eq(schema.inventoryMaster.partNumber, PN("PADS")));
    const ids = [pads!.id, oil.ok ? oil.data.id : "", off.ok ? off.data.id : ""];

    asGarage(garageId, ["view"]);
    expect((await garage.importInventoryItems(ids)).ok).toBe(false);

    asGarage(garageId);
    const found = await garage.searchInventoryMaster(`ZZ${stamp}`);
    expect(found.ok && found.data.items.map((i) => i.partNumber).sort()).toEqual([PN("OIL"), PN("PADS")]);

    const r = await garage.importInventoryItems(ids);
    expect(r.ok && r.data).toMatchObject({ added: 2, skipped: 1, unpriced: 0 });
    const parts = await db.select().from(schema.part).where(eq(schema.part.garageId, garageId));
    const oilPart = parts.find((p) => p.partNumber === PN("OIL"))!;
    expect(oilPart).toMatchObject({ unit: "litre", sellingPrice: 65000, isUniversal: true, inventoryMasterId: ids[1] });
    const padsPart = parts.find((p) => p.partNumber === PN("PADS"))!;
    const compat = await db.select().from(schema.partCompatibility).where(eq(schema.partCompatibility.partId, padsPart.id));
    expect(compat.map((c) => c.vehicleModelId)).toEqual([modelId]);

    // Second time: nothing new, and the search marks them as already in the catalogue.
    expect((await garage.importInventoryItems(ids)).ok).toBe(false);
    const again = await garage.searchInventoryMaster(PN("PADS"));
    expect(again.ok && again.data.items[0]?.state).toBe("imported");

    // Master edits don't touch the garage's copy.
    asAdmin();
    await console_.saveInventoryItem(pads!.id, item("PADS", { name: "Renamed in master" }));
    const [still] = await db.select().from(schema.part).where(eq(schema.part.id, padsPart.id));
    // Saving adds the fitted models to the name, so the copy carries them from the import.
    expect(still!.name).toBe(`ZZ Item PADS ${stamp} - (ZZ Make ${stamp} Swift)`);
    expect(still!.name).toBe(padsPart.name);
  });

  it("skips an item whose part number the garage already uses", async () => {
    await db.insert(schema.part).values({ garageId: otherGarageId, partNumber: PN("PADS"), name: "Own pads", sellingPrice: 100000 });
    const [pads] = await db.select().from(schema.inventoryMaster).where(eq(schema.inventoryMaster.partNumber, PN("PADS")));
    asGarage(otherGarageId);
    const s = await garage.searchInventoryMaster(PN("PADS"));
    expect(s.ok && s.data.items[0]?.state).toBe("number_taken");
    expect((await garage.importInventoryItems([pads!.id])).ok).toBe(false);
    const rows = await db.select().from(schema.part).where(and(eq(schema.part.garageId, otherGarageId), eq(schema.part.partNumber, PN("PADS"))));
    expect(rows).toHaveLength(1);
  });

  it("Import All copies every active item the garage lacks, once, with one activity entry", async () => {
    const [f] = await db.insert(schema.garage).values({ code: `IF${stamp}`, name: "Fresh Garage" }).returning();
    freshGarageId = f!.id;
    const active = await db.select({ id: schema.inventoryMaster.id }).from(schema.inventoryMaster).where(eq(schema.inventoryMaster.isActive, true));

    asGarage(freshGarageId, ["view"]);
    expect((await garage.importAllInventoryItems()).ok).toBe(false);

    asGarage(freshGarageId);
    const before = await garage.searchInventoryMaster("");
    expect(before.ok && before.data.importable).toBe(active.length);
    const r = await garage.importAllInventoryItems();
    expect(r.ok && r.data.added).toBe(active.length);
    const parts = await db.select({ id: schema.part.id }).from(schema.part).where(eq(schema.part.garageId, freshGarageId));
    expect(parts).toHaveLength(active.length);
    const logs = await db.select().from(schema.activityLog).where(eq(schema.activityLog.garageId, freshGarageId));
    expect(logs).toHaveLength(1);

    expect((await garage.importAllInventoryItems()).ok).toBe(false);
    const after = await garage.searchInventoryMaster("");
    expect(after.ok && after.data.importable).toBe(0);
  });

  it("numbers a master item left without a part number from its category, and keeps it on edit", async () => {
    asAdmin();
    const prefix = `CV-${`Zq${stamp}`.slice(0, 3).toUpperCase()}`;
    const a = await console_.saveInventoryItem(null, item("AUTO1", { partNumber: "", categoryId, name: `ZZ Auto A ${stamp}` }));
    const b = await console_.saveInventoryItem(null, item("AUTO2", { partNumber: "", categoryId, name: `ZZ Auto B ${stamp}` }));
    expect(a.ok && b.ok).toBe(true);
    const ids = [a.ok ? a.data.id : "", b.ok ? b.data.id : ""];
    numberedIds.push(...ids);
    const rows = await db.select().from(schema.inventoryMaster).where(inArray(schema.inventoryMaster.id, ids));
    const [na, nb] = ids.map((id) => rows.find((r) => r.id === id)!.partNumber);
    expect(na).toMatch(new RegExp(`^${prefix}-\\d{3,}$`));
    expect(Number(nb!.split("-").pop())).toBe(Number(na!.split("-").pop()) + 1);

    expect((await console_.saveInventoryItem(ids[0]!, item("AUTO1", { partNumber: "", categoryId, name: `ZZ Auto A2 ${stamp}` }))).ok).toBe(true);
    const [kept] = await db.select().from(schema.inventoryMaster).where(eq(schema.inventoryMaster.id, ids[0]!));
    expect(kept!.partNumber).toBe(na);
  });

  // The prefix comes from the part's name, brand, make and model, as the Add Part form suggests (#43): a part always
  // has a name, so its category no longer decides the number.
  it("numbers a garage part left without a part number from its name, and keeps it on edit", async () => {
    asGarage(garageId, ["view", "create", "edit"]);
    const parts = await import("@bms-carvolf/core/features/inventory/parts/actions");
    const input = (name: string, over: Record<string, unknown> = {}) => ({
      name, partNumber: "", type: "part" as const, categoryId, brandId: "", brandCustom: "", isUniversal: true, modelIds: [], unit: "nos" as const,
      hsnCode: "", taxRate: "1800", purchasePrice: "", sellingPrice: "100", mrp: "", reorderLevel: "", maxLevel: "", rack: "", shelf: "", openingStock: "", description: "", ...over,
    });
    // "Auto part A" and "Auto part Again" share the initials APA, so they number in sequence.
    const a = await parts.createPart(input("Auto part A"));
    const b = await parts.createPart(input("Auto part Again"));
    const c = await parts.createPart(input("Auto part C", { categoryId: "" }));
    expect(a.ok && a.message).toBe("Auto part A added as APA-001.");
    expect(b.ok && b.message).toBe("Auto part Again added as APA-002.");
    expect(c.ok && c.message).toBe("Auto part C added as APC-001.");

    const id = a.ok ? a.data.id : "";
    expect((await parts.updatePart(id, input("Auto part A renamed"))).ok).toBe(true);
    const [kept] = await db.select().from(schema.part).where(eq(schema.part.id, id));
    expect(kept).toMatchObject({ name: "Auto part A renamed", partNumber: "APA-001" });
  });

  it("blocks deleting an imported item for Admins; a Super Admin override keeps the garage's part", async () => {
    const [pads] = await db.select().from(schema.inventoryMaster).where(eq(schema.inventoryMaster.partNumber, PN("PADS")));
    asAdmin();
    expect((await console_.deleteInventoryItem(pads!.id)).ok).toBe(false);
    expect((await console_.deleteInventoryItem(pads!.id, true)).ok).toBe(false);
    asAdmin("super_admin");
    expect((await console_.deleteInventoryItem(pads!.id, true)).ok).toBe(true);
    const kept = await db.select().from(schema.part).where(and(eq(schema.part.garageId, garageId), eq(schema.part.partNumber, PN("PADS"))));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.inventoryMasterId).toBeNull();
  });
});
