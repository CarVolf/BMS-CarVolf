import { AGE_BUCKETS, AGE_LABELS } from "@bms-carvolf/core/features/inventory/supplier-bills/money";
import { owedToSuppliers } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv } from "@bms-carvolf/core/server/export";

/** GET /supplier-bills/owed/export: what each supplier is owed, by how overdue it is. */
export function GET(request: Request) {
  return exportCsv({
    module: "supplier_bills",
    request,
    filename: (ctx) => `owed-to-suppliers-${ctx.garage.code}`,
    build: async (ctx) => {
      const rows = await owedToSuppliers(ctx);
      return {
        header: ["Supplier", "Owed", ...AGE_BUCKETS.map((b) => AGE_LABELS[b]), "Credit to Use"],
        rows: rows.map((r) => [r.name, paiseToCsv(r.owed), ...AGE_BUCKETS.map((b) => paiseToCsv(r.ages[b])), paiseToCsv(r.creditLeft)]),
        audit: { entityType: "supplier_bill", summary: `Exported what is owed to ${rows.length} ${rows.length === 1 ? "supplier" : "suppliers"}` },
      };
    },
  });
}
