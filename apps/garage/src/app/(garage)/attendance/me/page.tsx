import { connection } from "next/server";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CalendarOff } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { DayLegend } from "@/features/attendance/day-badge";
import { ApplyLeaveButton } from "@/features/attendance/leave-form";
import { LeaveTable } from "@/features/attendance/leave-table";
import { MonthCalendar } from "@/features/attendance/month-calendar";
import { MonthSwitcher } from "@/features/attendance/month-switcher";
import { LeaveBalanceCard, MonthSummaryCard } from "@/features/attendance/person-summary";
import { attendancePerson, calendarFor, leaveBalances, listLeaveRequests, recordsBetween } from "@bms-carvolf/core/features/attendance/queries";
import { dayIST, dayKind, durationLabel, leaveDays, monthLabel, monthParam, timeIST, workedMinutes } from "@bms-carvolf/core/features/attendance/rules";
import { SelfCheckCard, type SelfCheckState } from "@/features/attendance/self-check-card";
import { attendanceTabs } from "@bms-carvolf/core/features/attendance/tabs";
import { dayLabel } from "@bms-carvolf/core/features/attendance/register";
import { leaveTableRows, personMonth } from "@/features/attendance/view";
import { can, hasSelfAttendance } from "@bms-carvolf/authorization/access";
import { formatDate } from "@bms-carvolf/utils/format";
import { requireGarage } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "My Attendance" };

/** Self-service: open to everyone in a garage with the Attendance module, for their own record only. */
export default async function MyAttendancePage({ searchParams }: PageProps<"/attendance/me">) {
  const ctx = await requireGarage();
  if (!hasSelfAttendance(ctx.access)) redirect("/no-access?module=attendance");
  await connection(); // "today" and late/absent days are relative to now
  const sp = await searchParams;
  const now = new Date();
  const today = dayIST(now);
  const month = monthParam(sp.month, today);
  const code = typeof sp.code === "string" ? sp.code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) : "";
  const g = ctx.garage.id;
  const tabs = <PageTabs tabs={attendanceTabs(ctx.access)} label="Attendance sections" />;

  const person = ctx.support ? null : await attendancePerson(g, ctx.staff.id);
  if (!person) {
    return (
      <>
        <PageHeader title="My Attendance" />
        {tabs}
        <Card>
          <EmptyState icon={CalendarOff} title="There's no staff record to keep attendance for." description="CarVolf support and accounts without a staff record don't check in." />
        </Card>
      </>
    );
  }

  const year = Number(month.slice(0, 4));
  const [data, todayRecs, requests] = await Promise.all([
    personMonth(g, person, month, now),
    recordsBetween(g, today, today, person.id),
    listLeaveRequests(g, { staffId: person.id, status: "all", limit: 50 }),
  ]);
  const yearCal = await calendarFor(g, data.settings, today, `${year}-01-01`, `${year}-12-31`);
  const [balances, leaveRows] = await Promise.all([
    leaveBalances(g, person.id, year, data.settings, (r) => leaveDays(r.fromDay, r.toDay, r.halfDay, yearCal)),
    leaveTableRows(g, requests, { staffId: person.id, canEdit: false, canDecideOwn: false }, now),
  ]);

  const rec = todayRecs[0];
  const todayCal = await calendarFor(g, data.settings, today, today, today);
  const kind = dayKind(rec, today, todayCal, person.joiningDate);
  const state: SelfCheckState = {
    dateLabel: formatDate(today),
    shift: data.shift.label,
    inLabel: timeIST(rec?.checkIn),
    outLabel: timeIST(rec?.checkOut),
    worked: durationLabel(rec?.checkIn && !rec.checkOut ? workedMinutes(rec.checkIn, now) : workedMinutes(rec?.checkIn, rec?.checkOut)),
    kind,
    statusLabel: dayLabel(kind, rec, todayCal.holidays.get(today)),
    next: rec?.checkOut ? "done" : rec?.checkIn ? "out" : kind === "leave" ? "on_leave" : "in",
    requireQr: data.settings.requireQr,
    requireLocation: data.settings.requireLocation,
    qrReady: Boolean(data.settings.qrToken),
  };

  return (
    <>
      <PageHeader title={can(ctx.access, "attendance", "view") ? "Attendance" : "My Attendance"} description={`${person.name} · ${person.employeeCode}`} />
      <PageTabs tabs={attendanceTabs(ctx.access)} label="Attendance sections" actions={<ApplyLeaveButton today={today} />} />
      <div className="flex flex-col gap-4">
        <SelfCheckCard state={state} initialCode={code} />
        <TabsRow filters={<MonthSwitcher month={month} path="/attendance/me" maxMonth={today.slice(0, 7)} />} className="mb-0" />
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <Card>
            <CardContent className="flex flex-col gap-4">
              <MonthCalendar cells={data.cells} offset={data.offset} />
              <DayLegend />
            </CardContent>
          </Card>
          <div className="flex flex-col gap-4">
            <MonthSummaryCard summary={data.summary} title={`${monthLabel(month)} Summary`} />
            <LeaveBalanceCard balances={balances} year={year} />
          </div>
        </div>
        <Card className="gap-0 pb-0">
          <CardHeader className="pb-4">
            <CardTitle>My Leave Requests</CardTitle>
          </CardHeader>
          {leaveRows.length ? (
            <LeaveTable rows={leaveRows} showStaff={false} label="My leave requests" />
          ) : (
            <EmptyState icon={CalendarOff} title="No leave requests yet." description="Use Apply Leave to ask for time off." />
          )}
        </Card>
      </div>
    </>
  );
}
