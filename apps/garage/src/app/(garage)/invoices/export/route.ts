import { invoiceTag } from "@bms-carvolf/core/config/status";
import { INVOICE_SORT, listInvoices } from "@bms-carvolf/core/features/invoices/queries";
import { INVOICE_KIND_LABELS } from "@bms-carvolf/core/features/invoices/schemas";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv, exportedCount, exportListParams, isoDateIST, param, yesNo } from "@bms-carvolf/core/server/export";

/**
 * GET /invoices/export: the active branch's invoices with the list's search, filters and sort
 * (?q=&status=&kind=&payer=&from=&to=&sort=), through listInvoices without pagination, capped at
 * EXPORT_ROW_LIMIT rows.
 */
export function GET(request: Request) {
  return exportCsv({
    module: "invoices",
    request,
    filename: (ctx) => `invoices-${ctx.branch.code}`,
    build: async (ctx, sp) => {
      const filters = { status: param(sp, "status"), kind: param(sp, "kind"), payer: param(sp, "payer"), from: param(sp, "from"), to: param(sp, "to") };
      const { rows, total } = await listInvoices(exportListParams(sp, INVOICE_SORT), filters, ctx);
      return {
        header: ["Invoice No.", "Kind", "Job ID", "Date", "Due Date", "Customer", "Vehicle", "Registration", "Amount", "Paid", "Balance", "Status", "Overdue", "Pay Later"],
        rows: rows.map((r) => {
          const open = r.display !== "draft" && r.display !== "void";
          return [
            r.number ?? "",
            INVOICE_KIND_LABELS[r.kind],
            r.jobNumber,
            isoDateIST(r.date),
            r.dueDate,
            r.customerName,
            r.vehicle,
            r.registrationNo,
            paiseToCsv(r.total),
            open ? paiseToCsv(r.amountPaid) : "",
            open ? paiseToCsv(r.total - r.amountPaid) : "",
            invoiceTag[r.display].label,
            yesNo(r.overdue),
            yesNo(r.payLater),
          ];
        }),
        audit: { entityType: "invoice", summary: `Exported ${exportedCount(rows.length, total, "invoice")} (${ctx.branch.name})` },
      };
    },
  });
}
