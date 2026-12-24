import { estimateStatus } from "@bms-carvolf/core/config/status";
import { ESTIMATE_SORT, listEstimates } from "@bms-carvolf/core/features/estimates/queries";
import { estimateView } from "@bms-carvolf/core/features/estimates/schemas";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv, exportedCount, exportListParams, isoDateIST, param } from "@bms-carvolf/core/server/export";

/**
 * GET /estimates/export: current estimate versions at the active branch with the list's search,
 * status tab (every status when missing) and sort (?q=&status=&sort=), through listEstimates without pagination, capped
 * at EXPORT_ROW_LIMIT rows.
 */
export function GET(request: Request) {
  return exportCsv({
    module: "estimates",
    request,
    filename: (ctx) => `estimates-${ctx.branch.code}`,
    build: async (ctx, sp) => {
      const { rows, total } = await listEstimates(exportListParams(sp, ESTIMATE_SORT), { status: estimateView(param(sp, "status") ?? "all") }, ctx);
      return {
        header: ["Estimate No.", "Version", "Job ID", "Customer", "Vehicle", "Registration", "Labour", "Parts", "Total", "Status", "Valid Until"],
        rows: rows.map((r) => [
          r.number,
          r.version,
          r.jobNumber,
          r.customerName,
          r.vehicle,
          r.registrationNo,
          paiseToCsv(r.labour),
          paiseToCsv(r.parts),
          paiseToCsv(r.total),
          estimateStatus[r.display].label,
          isoDateIST(r.validUntil),
        ]),
        audit: { entityType: "estimate", summary: `Exported ${exportedCount(rows.length, total, "estimate")} (${ctx.branch.name})` },
      };
    },
  });
}
