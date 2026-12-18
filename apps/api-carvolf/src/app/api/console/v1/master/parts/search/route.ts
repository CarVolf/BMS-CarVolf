import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { counts, line, masterSearch, type MasterRow } from "@bms-carvolf/core/server/api/console-master";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { inventoryMasterStats, listInventoryItems } from "@bms-carvolf/core/features/platform/masters/inventory-queries";
import { formatRate } from "@bms-carvolf/core/features/platform/masters/schemas";
import { listPartBrands, listPartCategories, partsMasterStats } from "@bms-carvolf/core/features/platform/masters/parts-queries";

const schema = masterSearch(["categories", "brands", "inventory"] as const);

const rupees = (paise: number | null) => (paise == null ? null : `MRP ₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);

/**
 * POST /api/console/v1/master/parts/search: part categories, part brands, or the inventory master. Category and brand
 * rows carry `values` for the app's edit forms (the tax rate as the form sends it, a string of basis points).
 */
export const POST = consoleRoute({ area: "parts_master", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const params = { q: f.q || undefined, page: f.page, size: f.limit };
  let items: MasterRow[];
  let total: number;
  if (f.kind === "categories") {
    const r = await listPartCategories(params);
    total = r.total;
    items = r.rows.map((c) => ({ id: c.id, name: c.name, detail: line(c.hsnCode && `HSN ${c.hsnCode}`, c.defaultTaxRate != null && `GST ${formatRate(c.defaultTaxRate)}`), meta: counts([c.parts, "part"]), status: null, values: { name: c.name, hsnCode: c.hsnCode, defaultTaxRate: c.defaultTaxRate == null ? null : String(c.defaultTaxRate) } }));
  } else if (f.kind === "brands") {
    const r = await listPartBrands(params);
    total = r.total;
    items = r.rows.map((b) => ({ id: b.id, name: b.name, detail: b.isOem ? "OEM" : "Aftermarket", meta: counts([b.parts, "part"]), status: null, values: { name: b.name, isOem: b.isOem } }));
  } else {
    const r = await listInventoryItems(params);
    total = r.total;
    items = r.rows.map((i) => ({ id: i.id, name: i.name, detail: line(i.partNumber, i.category, i.brand), meta: line(rupees(i.mrp), counts([i.garages, "garage"])), status: i.isActive ? "active" : "inactive" }));
  }
  let stats = null;
  if (f.withSummary) {
    const [p, inv] = await Promise.all([partsMasterStats(), inventoryMasterStats()]);
    stats = [{ label: "Categories", value: p.categories }, { label: "Brands", value: p.brands }, { label: "Inventory Items", value: inv.items }, { label: "Garages Using It", value: inv.garages }];
  }
  return ok({ items, page: f.page, limit: f.limit, total, stats });
});
