import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Printer } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Button } from "@bms-carvolf/ui/button";
import { can } from "@bms-carvolf/authorization/access";
import { loadReport, REPORT_SCREEN_ROWS, reportSetup } from "@bms-carvolf/core/features/reports/load";
import { ReportFilters } from "@/features/reports/report-filters";
import { ReportView } from "@/features/reports/report-view";
import { canReport, isReportKey, reportDef, reportHidden, reportQuery, visibleReports } from "@bms-carvolf/core/features/reports/reports";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

type Props = {
  params: Promise<{ report: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { report } = await params;
  return { title: isReportKey(report) ? `${reportDef(report).label} Report` : "Reports" };
}

export default async function ReportPage({ params, searchParams }: Props) {
  const ctx = await requireModule("reports");
  const { report } = await params;
  if (!isReportKey(report)) notFound();
  const def = reportDef(report);
  const setup = await getInventorySettings(ctx.garage.id);
  if (reportHidden(report, setup)) notFound();
  if (!canReport(ctx.access, report)) redirect(`/no-access?module=${def.source}`);
  await connection(); // periods are relative to today
  const s = reportSetup(await searchParams, ctx, report);
  const loaded = await loadReport(report, s.scope, s.range, REPORT_SCREEN_ROWS);
  const query = (qs: string) => (qs ? `?${qs}` : "");

  return (
    <>
      <PageHeader title={`${def.label} Report`} description={`${s.branchName} · ${def.periodic ? `${s.periodLabel}, ${s.span}` : s.span}`} />
      <PageTabs
        label="Reports"
        tabs={visibleReports(ctx.access, setup).map((r) => ({ href: `/reports/${r.key}${query(reportQuery(s.filters, ctx.branch.id, r.periodic))}`, label: r.label }))}
        actions={
          canReport(ctx.access, report, "export") ? (
            <>
              <ExportCsvButton href={`/reports/${report}/export`} params={new URLSearchParams(s.qs)} />
              <Button variant="outline" asChild>
                <Link href={`/reports/${report}/print${query(s.qs)}`} {...NEW_TAB}>
                  <Printer />
                  Print Report
                </Link>
              </Button>
            </>
          ) : undefined
        }
      />
      <TabsRow
        filters={<ReportFilters period={s.filters.period} branch={s.filters.branch} activeBranchId={ctx.branch.id} branches={ctx.branches} periodic={def.periodic} />}
      />
      <ReportView
        report={loaded}
        links={{ jobs: can(ctx.access, "job_sheets", "view"), parts: can(ctx.access, "inventory", "view") }}
        downloads={canReport(ctx.access, report, "export") ? { href: `/reports/${report}/export`, qs: s.qs } : null}
      />
    </>
  );
}
