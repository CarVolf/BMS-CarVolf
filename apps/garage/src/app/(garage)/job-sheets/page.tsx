import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Card } from "@bms-carvolf/ui/card";
import { JobSheetsTable } from "@/features/job-sheets/job-sheets-table";
import { QueryTabs } from "@/components/layout/query-tabs";
import { EngineerFilter } from "@/features/job-sheets/list-controls";
import { engineerOptions, JOB_SHEET_SORT, jobSheetStats, listJobSheets } from "@bms-carvolf/core/features/job-sheets/queries";
import { DATE_FILTER_LABELS, DATE_FILTERS, JOB_SHEET_TAB_LABELS, JOB_SHEET_TABS, type JobSheetTab } from "@bms-carvolf/core/features/job-sheets/schemas";
import { branchJobLines } from "@bms-carvolf/core/features/jobs/lines";
import { productDef } from "@bms-carvolf/config/products";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { can } from "@bms-carvolf/authorization/access";
import { TabsRow } from "@/components/layout/tabs-row";

export const metadata: Metadata = { title: "Job Cards" };

const DATE_OPTIONS = DATE_FILTERS.map((d) => ({ value: d, label: DATE_FILTER_LABELS[d] }));

export default async function JobSheetsPage({ searchParams }: PageProps<"/job-sheets">) {
  const ctx = await requireModule("job_sheets");
  const sp = await searchParams;
  const params = parseListParams(sp, JOB_SHEET_SORT);
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  // Awaiting QC is a filter only for garages that use QC (Settings → Workflow).
  const qcOn = ctx.access.modules.includes("qc");
  const tabKeys = JOB_SHEET_TABS.filter((t) => qcOn || t !== "awaiting_qc");
  const tab: JobSheetTab = (tabKeys as readonly string[]).includes(str("tab") ?? "") ? (str("tab") as JobSheetTab) : tabKeys[0]!;
  const status = str("status");
  const date = str("date");
  // Only a branch with two lines that use job cards has anything to tell apart.
  const lines = branchJobLines(ctx);
  const pickLine = lines.length > 1;
  const product = pickLine ? str("line") : undefined;

  // People who are the engineer on an open sheet here start on My Jobs (from the staff link, not the role).
  const canCreate = can(ctx.access, "job_sheets", "create");
  const [engineers, stats] = await Promise.all([engineerOptions(), jobSheetStats()]);
  const engineer = str("engineer") ?? "all";
  const { rows, total, tabCounts } = await listJobSheets(params, { tab, status, engineer, date, product });
  const TABS = tabKeys.map((t) => ({ value: t, label: JOB_SHEET_TAB_LABELS[t], count: tabCounts[t] }));
  const filtered = Boolean(params.q || status || date || product || engineer !== "all");

  return (
    <>
      <PageHeader
        title="Job Cards"
        description="Services, parts, engineer and progress."
      />
      <PageTabs
        actions={
          <>
            <ExportCsvButton href="/job-sheets/export" params={{ ...sp, tab, engineer }} access={ctx.access} module="job_sheets" />
            {canCreate && (
              <Button asChild><Link href="/job-sheets/new"><Plus />Create Job Card</Link></Button>
            )}
          </>
        } section="service_order" access={ctx.access} label="Job Cards" />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Active" value={stats.active} />
        <StatCard label="Completed Today" value={stats.completedToday} />
        <StatCard label="Overdue" value={stats.overdue} hint="Expected delivery has passed" />
        <StatCard label="Awaiting Parts" value={stats.awaitingParts} />
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="job card number, Job ID, registration or customer">
            <EngineerFilter value={engineer} options={engineers} showMine />
            {pickLine && <UrlSelectFilter param="line" label="Product Line" options={lines.map((k) => ({ value: k, label: productDef(k).label }))} />}
            <UrlSelectFilter param="date" label="Opened" options={DATE_OPTIONS} />
          </TableToolbar>
        }
      >
        <QueryTabs param="tab" label="Job Card status" tabs={TABS} value={tab} className="mb-0" />
      </TabsRow>
      <Card className="gap-0 py-0">
        <JobSheetsTable rows={rows} filtered={filtered} mine={engineer === "me"} canCreate={canCreate} showLine={pickLine} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
