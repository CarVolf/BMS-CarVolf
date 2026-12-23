import { formatDate, formatDateTime } from "@bms-carvolf/utils/format";
import { addDays } from "@bms-carvolf/core/features/overview/periods";
import { collectionsCsv, gstCsv, gstr1SectionCsv, salesCsv, slowMovingCsv, stockCsv, turnaroundCsv, type CsvHeader } from "@bms-carvolf/core/features/reports/export";
import { GSTR1_SECTIONS, isGstr1Section } from "@bms-carvolf/core/features/reports/gstr1";
import { EXPORT_ROW_LIMIT, loadReport, reportSetup } from "@bms-carvolf/core/features/reports/load";
import { isReportKey, reportDef, reportHidden } from "@bms-carvolf/core/features/reports/reports";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { assertCan, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { exportCsv } from "@bms-carvolf/core/server/export";

type Props = { params: Promise<{ report: string }> };

/**
 * GET /reports/<report>/export?period=&branch=: the report as CSV. The GST report also takes
 * `section` (b2b, b2cl, b2cs, exemp, hsnb2b, hsnb2c, docs): one GSTR-1 table in the GST offline
 * tool's columns, ready to import. Needs Reports · Export and
 * View on the report's source module (PERM-127); exportCsv checks the first, rate-limits and
 * logs the export.
 */
export async function GET(request: Request, { params }: Props) {
  const { report } = await params;
  if (!isReportKey(report)) return new Response("Not found", { status: 404 });
  const def = reportDef(report);
  try {
    await assertCan(def.source, "view");
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response(err.message, { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    throw err;
  }
  const sp = new URL(request.url).searchParams;
  const raw = sp.get("section");
  if (raw !== null && (report !== "gst" || !isGstr1Section(raw))) return new Response("Not found", { status: 404 });
  const section = GSTR1_SECTIONS.find((x) => x.key === raw);
  return exportCsv({
    module: "reports",
    request,
    filename: (ctx) => (section ? `gstr1-${section.file}-${reportSetup(sp, ctx, report).branchCode}` : `${report}-report-${reportSetup(sp, ctx, report).branchCode}`),
    build: async (ctx) => {
      // The stock reports need counted stock; garages that don't count it never get quantities.
      if (reportHidden(report, await getInventorySettings(ctx.garage.id))) throw new ForbiddenError(`${def.label} needs stock to be counted. Ask CarVolf to turn on Track Inventory.`);
      const s = reportSetup(sp, ctx, report);
      const loaded = await loadReport(report, s.scope, s.range, EXPORT_ROW_LIMIT);
      if (section && loaded.key === "gst") {
        return {
          csv: gstr1SectionCsv(loaded.data, section.key),
          audit: { entityType: "report", summary: `Exported GSTR-1 table ${section.table} ${section.label} (${s.branchName}, ${s.periodLabel.toLowerCase()})` },
        };
      }
      const head: CsvHeader = {
        report: def.label,
        garage: ctx.garage.name,
        branch: s.branchName,
        period: s.periodLabel,
        ...(def.periodic ? { from: s.range.from, to: addDays(s.range.to, -1) } : { from: s.today, to: s.today }),
        generated: formatDateTime(new Date()),
      };
      const csv = (() => {
        switch (loaded.key) {
          case "sales":
            return salesCsv(head, loaded.data);
          case "collections":
            return collectionsCsv(head, loaded.data);
          case "gst":
            return gstCsv(head, loaded.data);
          case "stock":
            return stockCsv(head, loaded.data);
          case "slow-moving":
            return slowMovingCsv(head, loaded.data, formatDate);
          case "turnaround":
            return turnaroundCsv(head, loaded.data, formatDateTime);
        }
      })();
      return {
        csv,
        audit: { entityType: "report", summary: `Exported the ${def.label} report (${s.branchName}, ${s.periodLabel.toLowerCase()})` },
      };
    },
  });
}
