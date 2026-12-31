import type { Metadata } from "next";
import { connection } from "next/server";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { ListDetailWorkspace } from "@/components/layout/list-detail-workspace";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { QueryTabs } from "@/components/layout/query-tabs";
import { StatCard } from "@/components/layout/stat-card";
import { TabsRow } from "@/components/layout/tabs-row";
import { AppointmentPanel } from "@/features/appointments/appointment-panel";
import { NewAppointmentButton } from "@/features/appointments/new-appointment";
import { AppointmentsTable } from "@/features/appointments/tables";
import { can } from "@bms-carvolf/authorization/access";
import { appointmentStats, bookingCalendar, getAppointment, listAppointments } from "@bms-carvolf/core/features/appointments/queries";
import { APPOINTMENT_PAGES, APPOINTMENT_TABS } from "@bms-carvolf/core/features/appointments/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { Card } from "@bms-carvolf/ui/card";
import { formatDateTime } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Appointments" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function AppointmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("appointments");
  await connection(); // "today" and whether a time has passed are relative to now
  const sp = await searchParams;
  const params = parseListParams(sp);
  const tab = APPOINTMENT_TABS.find((t) => t.key === str(sp.tab))?.key ?? "upcoming";
  const g = ctx.garage.id;
  const [{ rows, total }, stats, calendar, selected] = await Promise.all([
    listAppointments(g, ctx.branch.id, tab, params),
    appointmentStats(g, ctx.branch.id),
    bookingCalendar(g, ctx.branch.id),
    getAppointment(g, ctx.branches.map((b) => b.id), str(sp.appointment)),
  ]);
  // The visit opens where this garage opens visits: Check-In if it uses that step, else a Job Card.
  const arrive = !selected ? null
    : can(ctx.access, "check_in", "create") ? { href: `/check-in?appointment=${selected.id}`, label: "Check In Vehicle" }
    : can(ctx.access, "job_sheets", "create") ? { href: `/job-sheets/new?appointment=${selected.id}`, label: "Create Job Card" }
    : null;

  return (
    <>
      <PageHeader title="Appointments" description="Visits booked ahead, by phone or in the CarVolf app." />
      <PageTabs label="Appointments" tabs={APPOINTMENT_PAGES} actions={can(ctx.access, "appointments", "create") ? <NewAppointmentButton calendar={calendar} branchName={ctx.branch.name} /> : undefined} />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="To Confirm" value={stats.requests} />
        <StatCard label="Today" value={stats.today} />
        <StatCard label="Next 7 Days" value={stats.week} />
        <StatCard label="No-Shows" value={stats.noShows} hint="Last 30 days" />
      </div>
      <TabsRow filters={<TableToolbar inline placeholder="Customer, mobile or registration" />}>
        <QueryTabs param="tab" label="Appointment status" value={tab} tabs={APPOINTMENT_TABS.map((t) => ({ value: t.key, label: t.label, count: t.key === "requests" ? stats.requests : undefined }))} className="mb-0" />
      </TabsRow>
      <ListDetailWorkspace
        param="appointment"
        label="Selected appointment"
        panelTitle={selected ? `${selected.contactName}, ${formatDateTime(selected.scheduledFor)}` : null}
        panel={
          selected ? (
            <AppointmentPanel
              data={selected}
              now={new Date()}
              calendar={calendar}
              otherBranch={selected.branchId === ctx.branch.id ? null : (ctx.branches.find((b) => b.id === selected.branchId)?.name ?? "another branch")}
              can={{ edit: can(ctx.access, "appointments", "edit"), customers: can(ctx.access, "customers", "view"), vehicles: can(ctx.access, "vehicles", "view") }}
              arrive={arrive}
            />
          ) : null
        }
      >
        <Card className="gap-0 py-0">
          <AppointmentsTable rows={rows} tab={tab} selectedId={selected?.id ?? null} filtered={Boolean(params.q)} />
          <Pagination total={total} page={params.page} size={params.size} />
        </Card>
      </ListDetailWorkspace>
    </>
  );
}
