import "server-only";
import { sql } from "drizzle-orm";
import { fieldErrorsFrom } from "../../../lib/action";
import type { PlatformContext } from "../../../server/auth/session";
import type { Tx } from "../../../server/db/types";
import { vehicleModelLabels } from "../../../server/inventory/model-labels";
import { IMPORT_LISTS, type MasterListKind } from "./import-columns";
import { cleanCell, gstToBp, headerKey, nonEmptyRows, rupeesCell, yesNo } from "./import-format";
import {
  citySpec,
  facilitySpec,
  inventorySpec,
  makeSpec,
  modelSpec,
  partBrandSpec,
  partCategorySpec,
  serviceCategorySpec,
  serviceSpec,
  stateSpec,
  variantSpec,
  vehicleOptionSpec,
} from "./master-specs";
import { saveMasterIn, type SaveSpec } from "./server";
import {
  categorySchema,
  citySchema,
  facilitySchema,
  INVENTORY_TYPES,
  INVENTORY_UNITS,
  inventoryItemSchema,
  inventoryItemUpdateSchema,
  makeSchema,
  modelSchema,
  partBrandSchema,
  partCategorySchema,
  serviceSchema,
  stateSchema,
  variantSchema,
  vehicleOptionSchema,
  type VehicleOptionKind,
} from "./schemas";
import { OPTION_LISTS } from "./vehicle-option-tables";

/*
 * Master import: every row of the file goes through the same spec and saveMasterIn as a save
 * from the dialog, inside one transaction. A row updates the row its key matches (IMPORT_LISTS
 * → matchOn) and otherwise adds one; an import never renames or deletes. The preview runs the
 * whole import and rolls it back (garages' service copies aren't touched); the import itself
 * runs it again and keeps it only when no row has an error.
 */

export type RowError = { row: number; column?: string; message: string };
export type ImportReport = {
  rows: number;
  added: number;
  updated: number;
  unchanged: number;
  errors: RowError[];
  /** Things the Super Admin should know before importing ("Adds 2 categories: …"). */
  notes: string[];
  /** A problem with the whole file (a missing column); no row was read. */
  fileError?: string;
};

type Cells = (header: string) => string;
type Prepared = { key: string | null; spec: SaveSpec } | { errors: Omit<RowError, "row">[] } | { fields: Record<string, string[]> };
type Preparer = (cell: Cells) => Promise<Prepared>;
type Opts = { sync: boolean };

const lower = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const statusOf = (v: string) => (v.trim() === "" ? "active" : v.trim().toLowerCase());

/** Name → id (lower-cased keys) for a whole table. */
async function nameMap(tx: Tx, query: ReturnType<typeof sql>): Promise<Map<string, string>> {
  const rows = (await tx.execute<{ k: string; id: string }>(query)).rows;
  return new Map(rows.map((r) => [r.k, r.id]));
}

const bad = (column: string, message: string): Prepared => ({ errors: [{ column, message }] });
const yesNoOr = (cell: Cells, column: string, blank: boolean): boolean | Prepared => {
  const v = yesNo(cell(column), blank);
  return v === null ? bad(column, `Write Yes or No, not "${cell(column)}".`) : v;
};

/** Option name or code → code, for fuel, transmission and segment cells. */
async function optionCodes(tx: Tx, kind: VehicleOptionKind) {
  const { table } = OPTION_LISTS[kind];
  const rows = await tx.select({ code: table.code, name: table.name }).from(table);
  const map = new Map<string, string>();
  for (const r of rows) {
    map.set(lower(r.name), r.code);
    map.set(r.code, r.code);
  }
  return map;
}

/** One preparer per list: reads the lookups once, then turns each row into a save spec. */
const PREPARERS: Record<MasterListKind, (tx: Tx, ctx: PlatformContext, opts: Opts, notes: Map<string, string>) => Promise<Preparer>> = {
  inventory: async (tx, _ctx, _opts, notes) => {
    const items = await nameMap(tx, sql`select upper(part_number) as k, id from inventory_master`);
    const cats = await nameMap(tx, sql`select lower(name) as k, id from part_category_master`);
    const brands = await nameMap(tx, sql`select lower(name) as k, id from part_brand_master`);
    const models = await nameMap(tx, sql`select lower(mk.name) || ' - ' || lower(m.name) as k, m.id from vehicle_model m join vehicle_make mk on mk.id = m.make_id`);
    const labels = await vehicleModelLabels(tx);
    const fits = new Map<string, string[]>();
    for (const f of (await tx.execute<{ item_id: string; model_id: string }>(sql`select item_id, vehicle_model_id as model_id from inventory_master_fit`)).rows) {
      fits.set(f.item_id, [...(fits.get(f.item_id) ?? []), f.model_id]);
    }
    return async (cell) => {
      const type = lower(cell("Type"));
      if (type && !(INVENTORY_TYPES as readonly string[]).includes(type)) return bad("Type", `Use Part, Consumable, Tool or Other, not "${cell("Type")}".`);
      const unit = lower(cell("Unit"));
      if (unit && !(INVENTORY_UNITS as readonly string[]).includes(unit)) return bad("Unit", `Use ${INVENTORY_UNITS.join(", ")}, not "${cell("Unit")}".`);
      const categoryId = cell("Category") ? cats.get(lower(cell("Category"))) : null;
      if (categoryId === undefined) return bad("Category", `${cell("Category")} isn't a part category in the Parts Master.`);
      const brandId = cell("Brand") ? brands.get(lower(cell("Brand"))) : null;
      if (brandId === undefined) return bad("Brand", `${cell("Brand")} isn't a brand in the Parts Master.`);
      const isUniversal = yesNoOr(cell, "Universal", false);
      if (typeof isUniversal !== "boolean") return isUniversal;
      const isActive = yesNoOr(cell, "Active", true);
      if (typeof isActive !== "boolean") return isActive;
      const modelIds: string[] = [];
      for (const fit of cell("Fits Models").split(";").map((f) => f.trim()).filter(Boolean)) {
        const at = fit.indexOf(" - ");
        const id = at > 0 ? models.get(`${lower(fit.slice(0, at))} - ${lower(fit.slice(at + 3))}`) : undefined;
        if (!id) return bad("Fits Models", at > 0 ? `${fit} isn't a model in the Vehicle Master.` : `Write each fit as Make - Model, e.g. Maruti Suzuki - Swift (got "${fit}").`);
        modelIds.push(id);
      }
      const bp = gstToBp(cell("GST %"));
      const number = cell("Part Number").toUpperCase();
      const existing = number ? (items.get(number) ?? null) : null;
      // Updating an item with Fits Models blank keeps the fits it has.
      const keepFits = existing !== null && !isUniversal && modelIds.length === 0;
      if (keepFits) modelIds.push(...(fits.get(existing) ?? []));
      const parsed = (existing !== null ? inventoryItemUpdateSchema : inventoryItemSchema).safeParse({
        partNumber: cell("Part Number"),
        name: cell("Name"),
        type,
        categoryId: categoryId ?? "",
        brandId: brandId ?? "",
        unit,
        hsnCode: cell("HSN Code"),
        taxRate: bp === null || Number.isNaN(bp) ? cell("GST %") || undefined : bp,
        mrp: rupeesCell(cell("MRP")),
        sellingPrice: rupeesCell(cell("Selling Price")),
        isUniversal,
        modelIds: isUniversal ? [] : modelIds,
        isActive,
        description: cell("Description"),
      });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = parsed.data.partNumber || null;
      const spec = await inventorySpec(tx, existing, parsed.data, labels);
      if (spec.generated) notes.set("numbers", "Rows with a blank Part Number are added as new items with the next CV- number. Importing the same file again adds them again.");
      return { key, spec };
    };
  },

  partCategories: async (tx) => {
    const rows = await nameMap(tx, sql`select lower(name) as k, id from part_category_master`);
    return async (cell) => {
      const bp = gstToBp(cell("GST %"));
      if (Number.isNaN(bp)) return bad("GST %", `Enter the GST rate as a number, e.g. 18 (got "${cell("GST %")}").`);
      const parsed = partCategorySchema.safeParse({ name: cell("Name"), hsnCode: cell("HSN Code"), defaultTaxRate: bp === null ? "" : String(bp) });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = lower(parsed.data.name);
      return { key, spec: partCategorySpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  partBrands: async (tx) => {
    const rows = await nameMap(tx, sql`select lower(name) as k, id from part_brand_master`);
    return async (cell) => {
      const isOem = yesNoOr(cell, "OEM", false);
      if (typeof isOem !== "boolean") return isOem;
      const parsed = partBrandSchema.safeParse({ name: cell("Name"), isOem });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = lower(parsed.data.name);
      return { key, spec: partBrandSpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  facilities: async (tx) => {
    const rows = await nameMap(tx, sql`select lower(name) as k, id from facility_master`);
    return async (cell) => {
      const parsed = facilitySchema.safeParse({ name: cell("Name") });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = lower(parsed.data.name);
      return { key, spec: facilitySpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  services: async (tx, ctx, opts, notes) => {
    const cats = await nameMap(tx, sql`select lower(name) as k, id from service_category`);
    const rows = await nameMap(tx, sql`select category_id || ':' || lower(name) as k, id from service_master`);
    const added: string[] = [];
    return async (cell) => {
      const catName = cell("Category").replace(/\s+/g, " ");
      let categoryId = catName ? cats.get(lower(catName)) : undefined;
      if (catName && !categoryId) {
        // A category not in the Service Master yet is added (Delete All removes categories too).
        const cat = categorySchema.safeParse({ name: catName });
        if (!cat.success) return bad("Category", cat.error.issues[0]?.message ?? "Check the category.");
        const out = await saveMasterIn(tx, ctx, serviceCategorySpec(null, cat.data, opts));
        if (!("created" in out)) return bad("Category", "fieldErrors" in out ? (Object.values(out.fieldErrors)[0]?.[0] ?? "Check the category.") : "Check the category.");
        categoryId = out.created;
        cats.set(lower(catName), categoryId);
        added.push(cat.data.name);
        notes.set("categories", `Adds ${added.length === 1 ? "a service category" : `${added.length} service categories`}: ${added.join(", ")}.`);
      }
      const bp = gstToBp(cell("GST %"));
      const parsed = serviceSchema.safeParse({
        categoryId: categoryId ?? "",
        name: cell("Name"),
        description: cell("Description"),
        sacCode: cell("SAC Code"),
        price: rupeesCell(cell("Price")),
        minutes: cell("Minutes"),
        timeUnit: "min",
        taxRate: bp === null || Number.isNaN(bp) ? cell("GST %") || undefined : bp,
        status: statusOf(cell("Status")),
        parts: [],
      });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = `${parsed.data.categoryId}:${lower(parsed.data.name)}`;
      return { key, spec: serviceSpec(rows.get(key) ?? null, parsed.data, { keepParts: true, sync: opts.sync }) };
    };
  },

  makes: async (tx) => {
    const rows = await nameMap(tx, sql`select lower(name) as k, id from vehicle_make`);
    const segments = await optionCodes(tx, "segment");
    return async (cell) => {
      const segment = segments.get(lower(cell("Segment")));
      if (cell("Segment") && !segment) return bad("Segment", `${cell("Segment")} isn't a segment in the Vehicle Master.`);
      const parsed = makeSchema.safeParse({ name: cell("Name"), segment: segment ?? "", country: cell("Country"), status: statusOf(cell("Status")) });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = lower(parsed.data.name);
      return { key, spec: makeSpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  models: async (tx) => {
    const makes = await nameMap(tx, sql`select lower(name) as k, id from vehicle_make`);
    const rows = await nameMap(tx, sql`select make_id || ':' || lower(name) as k, id from vehicle_model`);
    return async (cell) => {
      const makeId = makes.get(lower(cell("Manufacturer")));
      if (cell("Manufacturer") && !makeId) return bad("Manufacturer", `${cell("Manufacturer")} isn't a manufacturer in the Vehicle Master.`);
      const parsed = modelSchema.safeParse({
        makeId: makeId ?? "",
        name: cell("Name"),
        bodyType: lower(cell("Body Type")),
        launchYear: cell("Launch Year"),
        status: statusOf(cell("Status")),
      });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = `${parsed.data.makeId}:${lower(parsed.data.name)}`;
      return { key, spec: modelSpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  variants: async (tx) => {
    const models = await nameMap(tx, sql`select lower(mk.name) || ' - ' || lower(m.name) as k, m.id from vehicle_model m join vehicle_make mk on mk.id = m.make_id`);
    const rows = await nameMap(tx, sql`select model_id || ':' || lower(name) || ':' || fuel || ':' || transmission as k, id from vehicle_variant`);
    const fuels = await optionCodes(tx, "fuel");
    const transmissions = await optionCodes(tx, "transmission");
    return async (cell) => {
      const modelId = models.get(`${lower(cell("Manufacturer"))} - ${lower(cell("Model"))}`);
      if (cell("Manufacturer") && cell("Model") && !modelId) return bad("Model", `${cell("Manufacturer")} ${cell("Model")} isn't a model in the Vehicle Master.`);
      const fuel = fuels.get(lower(cell("Fuel")));
      if (cell("Fuel") && !fuel) return bad("Fuel", `${cell("Fuel")} isn't a fuel type in the Vehicle Master.`);
      const transmission = transmissions.get(lower(cell("Transmission")));
      if (cell("Transmission") && !transmission) return bad("Transmission", `${cell("Transmission")} isn't a transmission in the Vehicle Master.`);
      const parsed = variantSchema.safeParse({
        modelId: modelId ?? "",
        name: cell("Name"),
        fuel: fuel ?? "",
        transmission: transmission ?? "",
        engineCc: cell("Engine cc"),
        status: statusOf(cell("Status")),
      });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const v = parsed.data;
      const key = `${v.modelId}:${lower(v.name)}:${v.fuel}:${v.transmission}`;
      return { key, spec: variantSpec(rows.get(key) ?? null, v) };
    };
  },

  fuel: (tx) => optionPreparer(tx, "fuel"),
  transmission: (tx) => optionPreparer(tx, "transmission"),
  segment: (tx) => optionPreparer(tx, "segment"),

  states: async (tx) => {
    const rows = await nameMap(tx, sql`select code as k, id from state`);
    return async (cell) => {
      const isUnionTerritory = yesNoOr(cell, "Union Territory", false);
      if (typeof isUnionTerritory !== "boolean") return isUnionTerritory;
      // Excel turns the GST code 08 into the number 8.
      const gst = cell("GST Code");
      const parsed = stateSchema.safeParse({ name: cell("Name"), code: cell("RTO Code"), gstCode: /^\d$/.test(gst) ? `0${gst}` : gst, isUnionTerritory });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = parsed.data.code;
      return { key, spec: stateSpec(rows.get(key) ?? null, parsed.data) };
    };
  },

  cities: async (tx) => {
    const states = await nameMap(tx, sql`select lower(name) as k, id from state union all select lower(code), id from state`);
    const rows = await nameMap(tx, sql`select state_id || ':' || lower(name) as k, id from city`);
    return async (cell) => {
      const stateId = states.get(lower(cell("State")));
      if (cell("State") && !stateId) return bad("State", `${cell("State")} isn't a state in the Location Master.`);
      const parsed = citySchema.safeParse({ stateId: stateId ?? "", name: cell("Name") });
      if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
      const key = `${parsed.data.stateId}:${lower(parsed.data.name)}`;
      return { key, spec: citySpec(rows.get(key) ?? null, parsed.data) };
    };
  },
};

async function optionPreparer(tx: Tx, kind: VehicleOptionKind): Promise<Preparer> {
  const { table } = OPTION_LISTS[kind];
  const all = await tx.select({ id: table.id, code: table.code, name: table.name }).from(table);
  const byName = new Map(all.map((r) => [lower(r.name), r.id]));
  const byCode = new Map(all.map((r) => [r.code, r.id]));
  return async (cell) => {
    const parsed = vehicleOptionSchema.safeParse({ name: cell("Name"), status: statusOf(cell("Status")) });
    if (!parsed.success) return { fields: fieldErrorsFrom(parsed.error) };
    const key = lower(parsed.data.name);
    const spec = vehicleOptionSpec(kind, byName.get(key) ?? byCode.get(key.replace(/[^a-z0-9]+/g, "_")) ?? null, parsed.data);
    if ("fieldErrors" in spec) return { fields: spec.fieldErrors };
    return { key, spec };
  };
}

/** Field errors → one error per column, using the list's column map. */
function columnErrors(kind: MasterListKind, fields: Record<string, string[]>): Omit<RowError, "row">[] {
  const columns = IMPORT_LISTS[kind].columns;
  return Object.entries(fields).map(([field, messages]) => {
    const top = field.split(".")[0]!;
    const column = columns.find((c) => c.fields?.includes(top))?.header;
    return { column, message: messages[0] ?? "Check this value." };
  });
}

/**
 * Run an import of `grid` (the file's rows, header first) inside `tx`. The caller decides whether
 * the transaction is kept. Rows are numbered as a spreadsheet shows them (the header is row 1).
 */
export async function runImportIn(tx: Tx, ctx: PlatformContext, kind: MasterListKind, grid: string[][], opts: Opts): Promise<ImportReport> {
  const report: ImportReport = { rows: 0, added: 0, updated: 0, unchanged: 0, errors: [], notes: [] };
  const list = IMPORT_LISTS[kind];
  // Keep spreadsheet row numbers: index in the file + 1.
  const numbered = grid.map((cells, i) => ({ cells, row: i + 1 })).filter((r) => nonEmptyRows([r.cells]).length > 0);
  const [header, ...data] = numbered;
  if (!header) return { ...report, fileError: "The file is empty." };
  const index = new Map<string, number>();
  header.cells.forEach((h, i) => {
    const k = headerKey(cleanCell(h));
    if (k && !index.has(k)) index.set(k, i);
  });
  // Every column must be in the file (cells may be blank): a missing column would blank that
  // field on every row the file updates.
  const missing = list.columns.filter((c) => !index.has(headerKey(c.header))).map((c) => c.header);
  if (missing.length) {
    return {
      ...report,
      fileError: `The first row is missing ${missing.length === 1 ? "the column" : "the columns"} ${missing.join(", ")}. Keep every column, even if its cells are blank: Download Current List gives a file with all of them.`,
    };
  }
  const known = new Set(list.columns.map((c) => headerKey(c.header)));
  const ignored = header.cells.map((h) => cleanCell(h)).filter((h) => h && !known.has(headerKey(h)));
  const notes = new Map<string, string>();
  if (ignored.length) notes.set("ignored", `Ignores ${ignored.length === 1 ? "the column" : "the columns"} ${ignored.join(", ")}.`);
  report.rows = data.length;
  if (data.length === 0) return { ...report, fileError: "The file has a header row but no rows under it." };

  const prepare = await PREPARERS[kind](tx, ctx, opts, notes);
  const seen = new Map<string, number>();
  for (const { cells, row } of data) {
    const cell: Cells = (h) => {
      const i = index.get(headerKey(h));
      return i === undefined ? "" : cleanCell(cells[i]);
    };
    const prepared = await prepare(cell);
    if ("errors" in prepared) {
      report.errors.push(...prepared.errors.map((e) => ({ row, ...e })));
      continue;
    }
    if ("fields" in prepared) {
      report.errors.push(...columnErrors(kind, prepared.fields).map((e) => ({ row, ...e })));
      continue;
    }
    if (prepared.key !== null) {
      const first = seen.get(prepared.key);
      if (first !== undefined) {
        report.errors.push({ row, message: `Same ${list.matchOn.split(".")[0]!.toLowerCase()} as row ${first}. Keep one of them.` });
        continue;
      }
      seen.set(prepared.key, row);
    }
    const out = await saveMasterIn(tx, ctx, prepared.spec);
    if ("created" in out) report.added++;
    else if ("updated" in out) report.updated++;
    else if ("unchanged" in out) report.unchanged++;
    else if ("fieldErrors" in out) report.errors.push(...columnErrors(kind, out.fieldErrors).map((e) => ({ row, ...e })));
    else report.errors.push({ row, message: "The row this updates no longer exists. Refresh and try again." });
  }
  report.notes = [...notes.values()];
  return report;
}
