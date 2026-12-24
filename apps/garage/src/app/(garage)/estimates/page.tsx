import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Plus } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { PageHeader } from "@/components/layout/page-header";
import { QueryTabs } from "@/components/layout/query-tabs";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { StatCard } from "@/components/layout/stat-card";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { EstimatesTable } from "@/features/estimates/estimates-table";
import { ESTIMATE_SORT, estimateStats, listEstimates } from "@bms-carvolf/core/features/estimates/queries";
import { ESTIMATE_VIEWS, estimateView } from "@bms-carvolf/core/features/estimates/schemas";
import { can } from "@bms-carvolf/authorization/access";
import { formatINR } from "@bms-carvolf/utils/format";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { estimateStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Estimates" };

const VIEWS = ESTIMATE_VIEWS.map((v) => ({ value: v, label: v === "open" ? "Open" : v === "all" ? "All" : estimateStatus[v].label }));

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function EstimatesPage({ searchParams }: Props) {
  const ctx = await requireModule("estimates");
  const sp = await searchParams;
  await connection(); // "Expired" depends on today's date
  const params = parseListParams(sp, ESTIMATE_SORT);
  const view = estimateView(typeof sp.status === "string" ? sp.status : undefined);
  const [{ rows, total }, stats] = await Promise.all([listEstimates(params, { status: view }), estimateStats()]);
  const canCreate = can(ctx.access, "estimates", "create");

  return (
    <>
      <PageHeader title="Estimates" description="Quotes waiting for the customer; approval moves them to a job card." />
      <PageTabs
        label="Estimates"
        tabs={[{ href: "/estimates", label: "Estimates" }]}
        actions={
          <>
            <ExportCsvButton href="/estimates/export" params={{ ...sp, status: view }} access={ctx.access} module="estimates" iconOnly />
            {canCreate && (
              <Button asChild><Link href="/estimates/new"><Plus />Create Estimate</Link></Button>
            )}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Open" value={stats.open} hint="Drafts and sent, on open jobs" />
        <StatCard label="Awaiting Approval" value={stats.awaiting} />
        <StatCard label="Approved (30 Days)" value={stats.approved30} />
        <StatCard label="Avg. Value" value={stats.avgValue != null ? formatINR(stats.avgValue / 100) : "—"} hint="Estimates sent in the last 30 days" />
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Estimate no., Job ID, customer, mobile or registration" />
        }
      >
        <QueryTabs param="status" label="Estimate status" tabs={VIEWS} value={view} className="mb-0" />
      </TabsRow>
      <Card className="gap-0 py-0">
        <EstimatesTable rows={rows} view={view} searching={Boolean(params.q)} canCreate={canCreate} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
