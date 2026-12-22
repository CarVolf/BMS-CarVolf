import { workOrderStatus } from "@bms-carvolf/core/config/status";
import { JOB_SHEET_SORT, listJobSheets } from "@bms-carvolf/core/features/job-sheets/queries";
import { JOB_SHEET_TABS, type JobSheetTab } from "@bms-carvolf/core/features/job-sheets/schemas";
import { branchJobLines } from "@bms-carvolf/core/features/jobs/lines";
import { isProductKey, productDef } from "@bms-carvolf/config/products";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv, exportedCount, exportListParams, isoDateTimeIST, param, yesNo } from "@bms-carvolf/core/server/export";

/**
 * GET /job-sheets/export: the active branch's job cards with the list's tab, search, filters and
 * sort (?tab=&q=&status=&engineer=&date=&line=&sort=), through listJobSheets without pagination, capped
 * at EXPORT_ROW_LIMIT rows. Without ?engineer= it opens on "My Jobs" exactly when the page does.
 */
export function GET(request: Request) {
  return exportCsv({
    module: "job_sheets",
    request,
    filename: (ctx) => `job-sheets-${ctx.branch.code}`,
    build: async (ctx, sp) => {
      const rawTab = param(sp, "tab") ?? "";
      const tab: JobSheetTab = (JOB_SHEET_TABS as readonly string[]).includes(rawTab) ? (rawTab as JobSheetTab) : JOB_SHEET_TABS[0];
      const engineer = param(sp, "engineer") ?? "all";
      const withLine = branchJobLines(ctx).length > 1;
      const { rows, total } = await listJobSheets(exportListParams(sp, JOB_SHEET_SORT), { tab, status: param(sp, "status"), engineer, date: param(sp, "date"), product: withLine ? param(sp, "line") : undefined }, ctx);
      return {
        header: ["Job Card No.", "Job ID", ...(withLine ? ["Product Line"] : []), "Customer", "Vehicle", "Registration", "Engineer", "Bay", "Started", "Expected", "Overdue", "Status", "Est. Total"],
        rows: rows.map((r) => [
          r.number,
          r.jobNumber,
          ...(withLine ? [isProductKey(r.productKey) ? productDef(r.productKey).label : r.productKey] : []),
          r.customerName,
          r.vehicle,
          r.registrationNo,
          r.engineer,
          r.bay,
          isoDateTimeIST(r.startedAt),
          isoDateTimeIST(r.expectedDeliveryAt),
          yesNo(r.overdue),
          workOrderStatus[r.status].label,
          paiseToCsv(r.estimatedTotal),
        ]),
        audit: { entityType: "work_order", summary: `Exported ${exportedCount(rows.length, total, "job card")} (${ctx.branch.name})` },
      };
    },
  });
}
