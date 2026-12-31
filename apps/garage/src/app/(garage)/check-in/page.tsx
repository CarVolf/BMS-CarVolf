import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { connection } from "next/server";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { QueryTabs } from "@/components/layout/query-tabs";
import { Card } from "@bms-carvolf/ui/card";
import { CheckInPanel } from "@/features/check-in/check-in-panel";
import { CheckInTable } from "@/features/check-in/check-in-table";
import { NewCheckInButton } from "@/features/check-in/new-check-in";
import { checkInStats, getCheckInPanel, getVehicleOption, listCheckIns } from "@bms-carvolf/core/features/check-in/queries";
import { CHECK_IN_TABS, type CheckInTab } from "@bms-carvolf/core/features/check-in/schemas";
import { getArrival } from "@bms-carvolf/core/features/appointments/queries";
import { ListDetailWorkspace } from "@/components/layout/list-detail-workspace";
import { staffOptions } from "@bms-carvolf/core/features/inspections/queries";
import { jobProducts } from "@bms-carvolf/config/products";
import { can } from "@bms-carvolf/authorization/access";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { TabsRow } from "@/components/layout/tabs-row";

export const metadata: Metadata = { title: "Check-In" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function CheckInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("check_in");
  await connection(); // "12 min ago" is relative to now
  const sp = await searchParams;
  const params = parseListParams(sp);
  const tab: CheckInTab = CHECK_IN_TABS.find((t) => t.key === str(sp.tab))?.key ?? "all";
  const jobId = str(sp.job);
  const g = ctx.garage.id;
  const canCreate = can(ctx.access, "check_in", "create");

  const [{ rows, total }, stats, panel, staff, vehiclePrefill, arrival] = await Promise.all([
    listCheckIns(g, ctx.branch.id, params, tab),
    checkInStats(g, ctx.branch.id),
    jobId ? getCheckInPanel(g, jobId) : Promise.resolve(null),
    staffOptions(g),
    canCreate ? getVehicleOption(g, str(sp.vehicle)) : Promise.resolve(null),
    canCreate && can(ctx.access, "appointments", "view") ? getArrival(g, ctx.branch.id, str(sp.appointment)) : Promise.resolve(null),
  ]);
  const now = new Date();
  const prefill = arrival?.vehicle ?? vehiclePrefill;

  return (
    <>
      <PageHeader
        title="Check-In"
        description="Arriving vehicles, until the customer decides."
      />
      <PageTabs
        actions={
          canCreate ? (
            <NewCheckInButton
              lines={jobProducts(ctx.branchProducts ?? [])}
              staff={staff}
              key={arrival?.id ?? "new"}
              prefill={prefill}
              arrival={arrival}
              defaultAdvisorId={ctx.staff.id}
              defaultOpen={sp.new === "1"}
              can={{ createCustomer: can(ctx.access, "customers", "create"), createVehicle: can(ctx.access, "vehicles", "create") }}
            />
          ) : undefined
        } section="service_order" access={ctx.access} label="Job Cards" />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Awaiting Decision" value={stats.awaiting} />
        <StatCard label="Estimates Sent" value={stats.estimatesSent} />
        <StatCard label="Checked In Today" value={stats.today} />
        <StatCard label="RWR (Today)" value={stats.rwrToday} />
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Job ID, customer, mobile or registration" />
        }
      >
        <QueryTabs param="tab" label="Check-in stages" value={tab} tabs={CHECK_IN_TABS.map((t) => ({ value: t.key, label: t.label }))} className="mb-0" />
      </TabsRow>
      <ListDetailWorkspace
        param="job"
        label="Selected job"
        panelTitle={panel ? `Job ${panel.job.jobNumber}` : null}
        panel={
          panel ? (
            <CheckInPanel
              data={panel}
              now={now}
              staff={staff}
              can={{ decide: can(ctx.access, "check_in", "edit"), viewInspections: can(ctx.access, "inspections", "view") }}
            />
          ) : null
        }
      >
        <Card className="gap-0 py-0">
          <CheckInTable
            rows={rows}
            now={now.toISOString()}
            selectedId={panel?.job.id ?? null}
            filtered={Boolean(params.q) || tab !== "all"}
            canCreate={canCreate}
          />
          <Pagination total={total} page={params.page} size={params.size} />
        </Card>
      </ListDetailWorkspace>
    </>
  );
}
