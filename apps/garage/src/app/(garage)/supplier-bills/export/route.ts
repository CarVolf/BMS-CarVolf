import { BILL_SORT, listSupplierBills } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { BILL_STATES, isBillState } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv, exportedCount, exportListParams, param } from "@bms-carvolf/core/server/export";

/** GET /supplier-bills/export: the list's bills with its search, filters and sort (?q=&status=&supplier=&sort=). */
export function GET(request: Request) {
  return exportCsv({
    module: "supplier_bills",
    request,
    filename: (ctx) => `supplier-bills-${ctx.garage.code}`,
    build: async (ctx, sp) => {
      const status = param(sp, "status");
      const { rows, total } = await listSupplierBills(exportListParams(sp, BILL_SORT), { status: isBillState(status) ? status : undefined, supplier: param(sp, "supplier") }, ctx);
      return {
        header: ["Supplier Bill No.", "Our No.", "Supplier", "Branch", "Bill Date", "Due Date", "Total", "Owed", "Status"],
        rows: rows.map((r) => [r.supplierBillNo, r.number, r.supplierName, r.branchName, r.billDate, r.dueDate, paiseToCsv(r.total), paiseToCsv(r.owed), BILL_STATES[r.state].label]),
        audit: { entityType: "supplier_bill", summary: `Exported ${exportedCount(rows.length, total, "supplier bill")}` },
      };
    },
  });
}
