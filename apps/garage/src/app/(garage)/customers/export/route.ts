import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";
import { CUSTOMER_SORT, listCustomers } from "@bms-carvolf/core/features/customers/queries";
import { CUSTOMER_TYPE_LABELS } from "@bms-carvolf/core/features/customers/schemas";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { exportCsv, exportedCount, exportListParams, isoDateIST, param } from "@bms-carvolf/core/server/export";

/**
 * GET /customers/export: the garage's customers with the list's search, type filter and sort
 * (?q=&type=&sort=), through listCustomers without pagination, capped at EXPORT_ROW_LIMIT rows.
 */
export function GET(request: Request) {
  return exportCsv({
    module: "customers",
    // Like the list itself: Super Admins only (garage roles reach customers through vehicles).
    allow: seesCustomerList,
    request,
    filename: (ctx) => `customers-${ctx.garage.code}`,
    build: async (ctx, sp) => {
      const { rows, total } = await listCustomers(exportListParams(sp, CUSTOMER_SORT), { type: param(sp, "type") }, ctx);
      return {
        header: ["Code", "Customer", "Company", "Type", "Mobile", "City", "Vehicles", "Last Visit", "Lifetime Spend"],
        rows: rows.map((r) => [
          r.code,
          r.name,
          r.companyName,
          CUSTOMER_TYPE_LABELS[r.type],
          formatMobile(r.phone),
          r.city,
          r.vehicles,
          isoDateIST(r.lastVisit),
          paiseToCsv(r.lifetimeSpend),
        ]),
        audit: { entityType: "customer", summary: `Exported ${exportedCount(rows.length, total, "customer")}` },
      };
    },
  });
}
