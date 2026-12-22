import { productDef } from "@bms-carvolf/config/products";
import { garagesForExport } from "@bms-carvolf/core/features/platform/garages/queries";
import { parseGarageFilters } from "@bms-carvolf/core/features/platform/garages/schemas";
import { garageStatus } from "@bms-carvolf/core/config/status";
import { exportPlatformCsv } from "@bms-carvolf/core/server/export";

/** GET /admin/garages/export: garages with the list's filters (?q=&status=&plan=&city=&line=). Console users with the Garages area only. */
export function GET(request: Request) {
  return exportPlatformCsv({
    area: "garages",
    request,
    filename: () => "garages",
    build: async (_ctx, sp) => {
      const rows = await garagesForExport(parseGarageFilters(sp));
      return {
        header: ["Code", "Garage", "Status", "Owner", "Owner Email", "City", "State", "Plan", "Cycle", "Product Lines", "Vehicles", "Joined"],
        rows: rows.map((r) => [
          r.code,
          r.name,
          garageStatus[r.status].label,
          r.ownerName,
          r.ownerEmail,
          r.city,
          r.state,
          r.planName,
          r.cycle,
          r.products.map((k) => productDef(k).label).join(", "),
          r.vehicles,
          r.createdAt.toISOString().slice(0, 10),
        ]),
        audit: { entityType: "garage", summary: `Exported ${rows.length} garages` },
      };
    },
  });
}
