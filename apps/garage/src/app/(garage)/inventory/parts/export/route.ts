import { partsForExport, STOCK_FILTERS } from "@bms-carvolf/core/features/inventory/parts/queries";
import { fitsLabel, stockView } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { stockStatus } from "@bms-carvolf/core/config/status";
import { hasModule } from "@bms-carvolf/authorization/access";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { exportCsv, param } from "@bms-carvolf/core/server/export";

const rupees = (paise: number | null) => (paise == null ? "" : (paise / 100).toFixed(2));

/** GET /inventory/parts/export: the catalogue with the list's filters (?q=&category=&brand=&make=&model=&stock=), capped at 10,000 parts. */
export function GET(request: Request) {
  return exportCsv({
    module: "inventory",
    request,
    filename: (ctx) => `parts-${ctx.garage.code}`,
    build: async (ctx, sp) => {
      const stock = param(sp, "stock");
      const { rows, trackQuantity: track } = await partsForExport(ctx.garage.id, ctx.branch.id, param(sp, "q")?.slice(0, 100), {
        category: param(sp, "category"),
        brand: param(sp, "brand"),
        make: param(sp, "make"),
        model: param(sp, "make") ? param(sp, "model") : undefined,
        stock: stock && (STOCK_FILTERS as readonly string[]).includes(stock) ? stock : undefined,
        archived: param(sp, "view") === "archived",
      });
      // Garages that don't count stock export In Stock / Out of Stock only, never quantities.
      // Reserved and Available go with job cards, unless older ones still hold stock.
      const held = hasModule(ctx.access, "job_sheets") || rows.some((r) => toMilli(r.reserved) !== 0);
      const qtyHeader = track ? ["On Hand", ...(held ? ["Reserved", "Available"] : []), "Reorder Level"] : [];
      return {
        header: ["Part No.", "Name", "Category", "Brand", "Fits", "Unit", "HSN", "GST %", "Purchase Price", "Selling Price", ...qtyHeader, "Status"],
        rows: rows.map((r) => [
          r.partNumber,
          r.name,
          r.category,
          r.brand,
          fitsLabel(r.isUniversal, r.models, 50).replace(/^Fits /, ""),
          r.unit,
          r.hsnCode,
          r.taxRate / 100,
          rupees(r.purchasePrice),
          rupees(r.sellingPrice),
          ...(track ? [formatQty(r.onHand), ...(held ? [formatQty(r.reserved), r.available] : []), r.reorderLevel ? formatQty(r.reorderLevel) : ""] : []),
          stockStatus[stockView(r, track).status].label,
        ]),
        audit: { entityType: "part", summary: `Exported ${rows.length} parts (${ctx.branch.name})` },
      };
    },
  });
}
