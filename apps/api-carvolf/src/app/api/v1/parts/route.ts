import { apiRoute, fromAction, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { listParts, partFilterOptions, STOCK_FILTERS } from "@bms-carvolf/core/features/inventory/parts/queries";
import { createPart } from "@bms-carvolf/core/features/inventory/parts/actions";
import type { PartInput } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { stockView } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";

/**
 * GET /api/v1/parts?q=&stock=in_stock|low_stock|out_of_stock&category=&page=&size=
 * The web's Parts Catalogue with stock at the chosen branch, by name, plus the categories in use
 * for the filter. The search is part names and numbers only. No purchase prices.
 *
 * trackQuantity false (Track Inventory off, set per garage by a CarVolf Super Admin; the default): the garage doesn't count stock.
 * onHand and available are then "0" and reorderLevel null (kept for older app builds); show
 * `status` / `inStock` only, never a quantity. low_stock then matches nothing.
 */
export const GET = apiRoute(async (request) => {
  await assertCan("inventory", "view");
  const url = new URL(request.url);
  const params = parseListParams(Object.fromEntries(url.searchParams));
  const stock = url.searchParams.get("stock") ?? undefined;
  const category = url.searchParams.get("category")?.trim() || undefined;
  const filters = { stock: STOCK_FILTERS.includes(stock as (typeof STOCK_FILTERS)[number]) ? stock : undefined, category };
  const [{ rows, total, trackQuantity }, options] = await Promise.all([listParts(params, filters), partFilterOptions()]);
  return ok({
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      partNumber: r.partNumber,
      category: r.category,
      brand: r.brand,
      unit: r.unit,
      sellingPrice: Number(r.sellingPrice),
      // Quantities stay numeric strings ("4.000"), as the web sends them.
      onHand: r.onHand,
      available: r.available,
      reorderLevel: trackQuantity ? r.reorderLevel : null,
      status: stockView(r, trackQuantity).status,
      inStock: stockView(r, trackQuantity).status !== "out_of_stock",
      isUniversal: r.isUniversal,
      models: r.models,
    })),
    total: Number(total),
    trackQuantity,
    categories: options.categories,
    page: params.page,
    size: params.size,
  });
});

/**
 * POST /api/v1/parts: the web's Add Part form. The body is the form's fields (`partSchema`): rupee
 * amounts and quantities as strings, `taxRate` in basis points, `partNumber` empty to have the
 * server number it. The action enforces inventory.create and books any opening stock at the
 * active branch. 201 { id }; 422 with field errors.
 */
export const POST = apiRoute(async (request) => fromAction(await createPart((await readJson(request)) as PartInput), 201));
