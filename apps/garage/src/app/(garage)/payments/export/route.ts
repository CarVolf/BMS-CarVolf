import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { AGE_BUCKET_LABELS } from "@bms-carvolf/core/features/payments/periods";
import { outstandingForExport } from "@bms-carvolf/core/features/payments/queries";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { exportCsv } from "@bms-carvolf/core/server/export";

/** GET /payments/export: the active branch's outstanding invoices as CSV (the Outstanding tab has no filters). */
export function GET(request: Request) {
  return exportCsv({
    module: "payments",
    request,
    filename: (ctx) => `outstanding-${ctx.branch.code}`,
    build: async (ctx) => {
      const rows = await outstandingForExport(ctx.garage.id, ctx.branch.id, todayIST());
      return {
        header: ["Invoice No.", "Customer", "Mobile", "Vehicle", "Registration", "Due Date", "Days Overdue", "Ageing", "Invoice Total", "Paid", "Amount Due", "Pay Later"],
        rows: rows.map((r) => [
          r.number,
          r.customerName,
          formatMobile(r.customerPhone),
          r.vehicle,
          r.registrationNo,
          r.dueDate,
          r.daysOverdue,
          AGE_BUCKET_LABELS[r.bucket],
          paiseToCsv(r.total),
          paiseToCsv(r.amountPaid),
          paiseToCsv(r.due),
          r.payLater ? "Yes" : "No",
        ]),
        audit: { entityType: "invoice", summary: `Exported ${rows.length} outstanding invoice${rows.length === 1 ? "" : "s"} at ${ctx.branch.name}` },
      };
    },
  });
}
