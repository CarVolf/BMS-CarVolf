import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { PlatformContext } from "@bms-carvolf/core/server/auth/session";
import type { Tx } from "@bms-carvolf/core/server/db/types";

vi.mock("next/cache", () => ({ updateTag: () => {}, revalidateTag: () => {}, cacheTag: () => {}, cacheLife: () => {} }));

const url = process.env.TEST_DATABASE_URL;

/** Thrown to roll a transaction back: every case imports for real, then undoes it. */
class Rollback extends Error {}

/**
 * One row in every master list, inside the test's transaction, so the tests don't depend on
 * seed data (CI's database has migrations only).
 */
async function fixtures(tx: Tx) {
  await tx.insert(schema.vehicleSegmentMaster).values({ code: "zz_seg", name: "ZZ Segment" } as never);
  await tx.insert(schema.fuelMaster).values({ code: "zz_fuel", name: "ZZ Fuel" } as never);
  await tx.insert(schema.transmissionMaster).values({ code: "zz_tx", name: "ZZ Transmission" } as never);
  const [make] = await tx.insert(schema.vehicleMake).values({ name: "ZZ Motors", segment: "zz_seg", country: "India" } as never).returning({ id: schema.vehicleMake.id });
  const [model] = await tx.insert(schema.vehicleModel).values({ makeId: make!.id, name: "ZZ Swift", bodyType: "hatchback", launchYear: 2020 } as never).returning({ id: schema.vehicleModel.id });
  await tx.insert(schema.vehicleVariant).values({ modelId: model!.id, name: "ZZ VXi", fuel: "zz_fuel", transmission: "zz_tx", engineCc: 1197 } as never);
  const [cat] = await tx.insert(schema.partCategoryMaster).values({ name: "ZZ Filters", hsnCode: "8421", defaultTaxRate: 1800 } as never).returning({ id: schema.partCategoryMaster.id });
  const [brand] = await tx.insert(schema.partBrandMaster).values({ name: "ZZ Bosch", isOem: true } as never).returning({ id: schema.partBrandMaster.id });
  const [item] = await tx
    .insert(schema.inventoryMaster)
    .values({ partNumber: "ZZ-FIL-001", name: "ZZ Oil Filter - (ZZ Motors ZZ Swift)", type: "part", categoryId: cat!.id, brandId: brand!.id, unit: "nos", hsnCode: "8421", taxRate: 1800, mrp: 45000, sellingPrice: 40000, description: "Spin-on, 3/4-16" } as never)
    .returning({ id: schema.inventoryMaster.id });
  await tx.insert(schema.inventoryMasterFit).values({ itemId: item!.id, vehicleModelId: model!.id });
  await tx.insert(schema.inventoryMaster).values({ partNumber: "ZZ-UNI-001", name: "ZZ Coolant", type: "consumable", unit: "litre", taxRate: 1800, isUniversal: true } as never);
  const [scat] = await tx.insert(schema.serviceCategory).values({ name: "ZZ Mechanical" }).returning({ id: schema.serviceCategory.id });
  await tx.insert(schema.serviceMaster).values({ categoryId: scat!.id, name: "ZZ Oil Change", sacCode: "9987", defaultPrice: 149950, defaultMinutes: 90, taxRate: 1800 } as never);
  await tx.insert(schema.facilityMaster).values({ name: "ZZ Wheel Alignment" } as never);
  const [st] = await tx.insert(schema.state).values({ name: "ZZ Pradesh", code: "ZQ", gstCode: "97" }).returning({ id: schema.state.id });
  await tx.insert(schema.city).values({ stateId: st!.id, name: "ZZ Nagar" });
}

describe.skipIf(!url)("master import (integration, rolled back)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const queries: string[] = [];
  const db = drizzle(pool, { schema, casing: "snake_case", logger: { logQuery: (q) => void queries.push(q) } });
  const userId = `mi-test-${Date.now().toString(36)}`;
  const ctx = { user: { id: userId, name: "Import Test", email: `${userId}@example.test` }, platform: { role: "super_admin", areas: [] } } as unknown as PlatformContext;

  let engine: typeof import("@bms-carvolf/core/features/platform/masters/import-engine");
  let exporter: typeof import("@bms-carvolf/core/features/platform/masters/import-export");
  let format: typeof import("@bms-carvolf/core/features/platform/masters/import-format");
  let lists: typeof import("@bms-carvolf/core/features/platform/masters/import-columns").IMPORT_LISTS;
  let csv: typeof import("@bms-carvolf/core/lib/csv");
  let kinds: readonly import("@bms-carvolf/core/features/platform/masters/import-columns").MasterListKind[];

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Import Test", email: `${userId}@example.test` });
    engine = await import("@bms-carvolf/core/features/platform/masters/import-engine");
    exporter = await import("@bms-carvolf/core/features/platform/masters/import-export");
    format = await import("@bms-carvolf/core/features/platform/masters/import-format");
    lists = (await import("@bms-carvolf/core/features/platform/masters/import-columns")).IMPORT_LISTS;
    csv = await import("@bms-carvolf/core/lib/csv");
    kinds = (await import("@bms-carvolf/core/features/platform/masters/schemas")).DELETE_ALL_KINDS;
  });
  afterAll(async () => {
    await db.delete(schema.user).where(sql`${schema.user.id} = ${userId}`);
    await pool.end();
  });

  async function inRollback(fn: (tx: Tx) => Promise<void>) {
    try {
      await db.transaction(async (tx) => {
        await fixtures(tx as unknown as Tx);
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
  }

  /** The list's export, written to CSV and read back the way the browser reads a file. */
  async function exported(tx: Tx, kind: (typeof kinds)[number]) {
    const { header, rows } = await exporter.masterExport(kind, tx);
    return { grid: format.parseCsv(`﻿${csv.toCsv(header, rows)}`), rows: rows.length };
  }
  const header = (kind: (typeof kinds)[number]) => lists[kind].columns.map((c) => c.header);

  it("imports every list's own export back with nothing to change", async () => {
    await inRollback(async (tx) => {
      for (const kind of kinds) {
        const { grid, rows } = await exported(tx, kind);
        expect(rows, kind).toBeGreaterThan(0);
        const r = await engine.runImportIn(tx, ctx, kind, grid, { sync: false });
        expect({ kind, fileError: r.fileError, errors: r.errors.slice(0, 3) }).toEqual({ kind, fileError: undefined, errors: [] });
        expect({ kind, added: r.added, updated: r.updated, unchanged: r.unchanged }).toEqual({ kind, added: 0, updated: 0, unchanged: rows });
      }
    });
  });

  it("inventory: updates by part number, numbers blank rows in order, and reports bad cells", async () => {
    await inRollback(async (tx) => {
      const { grid } = await exported(tx, "inventory");
      const [head, ...rows] = grid;
      const col = (h: string) => head!.indexOf(h);
      const filter = rows.find((r) => r[col("Part Number")] === "ZZ-FIL-001")!;
      expect(filter[col("Fits Models")]).toBe("ZZ Motors - ZZ Swift");
      const changed = [...filter];
      changed[col("Name")] = "ZZ Oil Filter (renamed)";
      const blank = (name: string) => {
        const row = [...filter];
        row[col("Part Number")] = "";
        row[col("Name")] = name;
        return row;
      };
      const wrong = blank("ZZ Wrong");
      wrong[col("Category")] = "No Such Category";
      const r = await engine.runImportIn(tx, ctx, "inventory", [head!, changed, blank("ZZ New One"), blank("ZZ New Two"), wrong], { sync: false });
      expect(r).toMatchObject({ updated: 1, added: 2, errors: [{ row: 5, column: "Category", message: "No Such Category isn't a part category in the Parts Master." }] });
      expect(r.notes.join(" ")).toMatch(/blank Part Number/);
      const numbers = (await tx.execute<{ n: string }>(sql`select part_number as n from inventory_master where name like 'ZZ New %' order by name`)).rows.map((x) => x.n);
      expect(numbers).toHaveLength(2);
      expect(numbers[0]).toMatch(/^CV-[A-Z]+-\d{3}$/);
      expect(Number(numbers[1]!.slice(-3))).toBe(Number(numbers[0]!.slice(-3)) + 1);
    });
  });

  it("inventory: names items from models added in the same transaction, reading the models once per import", async () => {
    await inRollback(async (tx) => {
      const head = header("inventory");
      const row = (name: string) => {
        const values: Record<string, string> = { Name: name, Type: "Part", Unit: "nos", "GST %": "18", "Selling Price": "100", "Fits Models": "ZZ Motors - ZZ Swift" };
        return head.map((h) => values[h] ?? "");
      };
      queries.length = 0;
      const r = await engine.runImportIn(tx, ctx, "inventory", [head, row("ZZ Fit A"), row("ZZ Fit B"), row("ZZ Fit C")], { sync: false });
      expect(r).toMatchObject({ added: 3, errors: [] });
      expect(queries.filter((q) => /from "vehicle_model" left join "vehicle_make"/.test(q))).toHaveLength(1);
      const names = (await tx.execute<{ name: string }>(sql`select name from inventory_master where name like 'ZZ Fit %' order by name`)).rows.map((x) => x.name);
      expect(names).toEqual(["A", "B", "C"].map((x) => `ZZ Fit ${x} - (ZZ Motors ZZ Swift)`));
    });
  });

  it("inventory: imports the Super Admin template filled from its dropdowns, and checks brand and category against the database", async () => {
    const tpl = await import("@bms-carvolf/core/features/platform/masters/inventory-template");
    const { buildXlsx } = await import("@bms-carvolf/core/lib/xlsx");
    const { readSheet } = await import("read-excel-file/node");
    await inRollback(async (tx) => {
      const live = await tpl.inventoryTemplateLists(tx);
      expect(live.categories).toContain("ZZ Filters");
      expect(live.brands).toContain("ZZ Bosch");
      expect(live.models).toContain("ZZ Motors - ZZ Swift");
      const book = tpl.inventoryTemplateBook(live);
      const head = header("inventory");
      const row = (values: Record<string, string>) => head.map((h) => values[h] ?? "");
      const pick = { Name: "ZZ Brake Pads", Type: "Part", Category: "ZZ Filters", Brand: "ZZ Bosch", Unit: "set", "HSN Code": "8708", "GST %": "18", MRP: "1250.50", "Selling Price": "1100", Universal: "No", "Fits Models": "ZZ Motors - ZZ Swift", Active: "Yes" };
      book.sheets[0]!.rows.push(row(pick), row({ ...pick, "Part Number": "ZZ-FIL-001", Name: "ZZ Oil Filter", "Fits Models": "" }));
      // Read back the way the Import dialog reads an .xlsx: the first sheet, numbers as text.
      const cells = await readSheet<string>(Buffer.from(buildXlsx(book)), { parseNumber: (v: string) => v });
      const grid = format.trimGrid(cells.map((r) => r.map((v) => (v == null ? "" : String(v)))));
      const ok = await engine.runImportIn(tx, ctx, "inventory", grid, { sync: false });
      expect({ fileError: ok.fileError, errors: ok.errors }).toEqual({ fileError: undefined, errors: [] });
      expect({ added: ok.added, updated: ok.updated }).toEqual({ added: 1, updated: 1 });
      const [saved] = (await tx.execute<{ c: string; b: string }>(sql`
        select c.name as c, b.name as b from inventory_master i join part_category_master c on c.id = i.category_id join part_brand_master b on b.id = i.brand_id where i.name = 'ZZ Brake Pads - (ZZ Motors ZZ Swift)'`)).rows;
      expect(saved).toEqual({ c: "ZZ Filters", b: "ZZ Bosch" });

      // The downloaded template carries every current item: imported back as it is, nothing changes;
      // changing one MRP updates that item and keeps its category, brand and fits.
      const full = await tpl.inventoryTemplate(tx);
      const fullCells = await readSheet<string>(Buffer.from(full.bytes), { parseNumber: (v: string) => v });
      const fullGrid = format.trimGrid(fullCells.map((r) => r.map((v) => (v == null ? "" : String(v)))));
      expect(fullGrid).toHaveLength(full.items + 1);
      const same = await engine.runImportIn(tx, ctx, "inventory", fullGrid, { sync: false });
      expect({ errors: same.errors, added: same.added, updated: same.updated, unchanged: same.unchanged }).toEqual({ errors: [], added: 0, updated: 0, unchanged: full.items });
      const at = (h: string) => head.indexOf(h);
      const edited = fullGrid.map((r) => (r[at("Part Number")] === "ZZ-FIL-001" ? Object.assign([...r], { [at("MRP")]: "1300" }) : r));
      const one = await engine.runImportIn(tx, ctx, "inventory", edited, { sync: false });
      expect({ errors: one.errors, added: one.added, updated: one.updated }).toEqual({ errors: [], added: 0, updated: 1 });
      const [kept] = (await tx.execute<{ mrp: string; c: string; b: string; fits: number }>(sql`
        select i.mrp, c.name as c, b.name as b, (select count(*)::int from inventory_master_fit f where f.item_id = i.id) as fits
        from inventory_master i join part_category_master c on c.id = i.category_id join part_brand_master b on b.id = i.brand_id where i.part_number = 'ZZ-FIL-001'`)).rows;
      expect({ ...kept, mrp: Number(kept!.mrp) }).toEqual({ mrp: 130000, c: "ZZ Filters", b: "ZZ Bosch", fits: 1 });

      // A name typed past the dropdown (or deleted from the master since the download) is refused on its row.
      const stale = [grid[0]!, row({ ...pick, Name: "ZZ Stale", Brand: "No Such Brand" }), row({ ...pick, Name: "ZZ Stale 2", Category: "No Such Category" })];
      const bad = await engine.runImportIn(tx, ctx, "inventory", stale, { sync: false });
      expect(bad.errors).toEqual([
        { row: 2, column: "Brand", message: "No Such Brand isn't a brand in the Parts Master." },
        { row: 3, column: "Category", message: "No Such Category isn't a part category in the Parts Master." },
      ]);
    });
  });

  it("refuses a file missing any column, so updates never blank fields it didn't carry", async () => {
    await inRollback(async (tx) => {
      const partial = await engine.runImportIn(tx, ctx, "inventory", [["Part Number", "Name", "Type", "Unit", "GST %"], ["ZZ-FIL-001", "ZZ Oil Filter", "Part", "nos", "18"]], { sync: false });
      expect(partial.fileError).toMatch(/Category/);
      const [item] = (await tx.execute<{ c: string | null }>(sql`select category_id as c from inventory_master where part_number = 'ZZ-FIL-001'`)).rows;
      expect(item!.c).not.toBeNull();
      const cities = await engine.runImportIn(tx, ctx, "cities", [["Name"], ["ZZ Town"]], { sync: false });
      expect(cities.fileError).toMatch(/State/);
    });
  });

  it("reads Excel-style cells: GST 0.18, a one-digit GST code, Yes/No, and the export's ' prefix", async () => {
    await inRollback(async (tx) => {
      await tx.execute(sql`insert into state (id, name, code, gst_code) select gen_random_uuid(), 'ZZ Five', 'ZF', '05' where not exists (select 1 from state where gst_code = '05')`);
      const r = await engine.runImportIn(tx, ctx, "states", [header("states").map((h) => h.toLowerCase()), ["ZZ Test State", "ZW", "5", "no"]], { sync: false });
      // "5" is read as 05, which another state already uses.
      expect(r.errors[0]).toMatchObject({ row: 2, column: "GST Code" });
      const cats = await engine.runImportIn(tx, ctx, "partCategories", [header("partCategories"), ["'-ZZ Dash Category", "", "0.18"]], { sync: false });
      expect(cats).toMatchObject({ added: 1, errors: [] });
      const [row] = (await tx.execute<{ name: string; r: number }>(sql`select name, default_tax_rate as r from part_category_master where name like '%ZZ Dash%'`)).rows;
      expect({ name: row!.name, r: Number(row!.r) }).toEqual({ name: "-ZZ Dash Category", r: 1800 });
    });
  });

  it("refuses repeated rows and keeps the first", async () => {
    await inRollback(async (tx) => {
      const dup = await engine.runImportIn(tx, ctx, "partBrands", [header("partBrands"), ["ZZ Brand", "No"], ["zz brand", "Yes"]], { sync: false });
      expect(dup).toMatchObject({ added: 1, errors: [{ row: 3 }] });
    });
  });

  it("services: adds a category the master doesn't have", async () => {
    await inRollback(async (tx) => {
      const head = header("services");
      const row = Object.fromEntries(head.map((h) => [h, ""])) as Record<string, string>;
      Object.assign(row, { Category: "ZZ New Category", Name: "ZZ Wash", Price: "₹1,499.50", Minutes: "45", "GST %": "18%" });
      const r = await engine.runImportIn(tx, ctx, "services", [head, head.map((h) => row[h]!)], { sync: false });
      expect(r).toMatchObject({ added: 1, errors: [] });
      expect(r.notes.join(" ")).toMatch(/ZZ New Category/);
      const [s] = (await tx.execute<{ p: string; m: number; t: number }>(sql`select default_price as p, default_minutes as m, tax_rate as t from service_master where name = 'ZZ Wash'`)).rows;
      expect({ p: Number(s!.p), m: Number(s!.m), t: Number(s!.t) }).toEqual({ p: 149950, m: 45, t: 1800 });
    });
  });
});
