import { connection } from "next/server";
import type { Metadata } from "next";
import Link from "next/link";
import { Users } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card } from "@bms-carvolf/ui/card";
import { ScrollRegion } from "@bms-carvolf/ui/scroll-region";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { DayCode, DayLegend } from "@/features/attendance/day-badge";
import { MonthSwitcher } from "@/features/attendance/month-switcher";
import { dayIST, durationLabel, monthLabel, monthParam } from "@bms-carvolf/core/features/attendance/rules";
import { attendanceTabs } from "@bms-carvolf/core/features/attendance/tabs";
import { monthRegister } from "@bms-carvolf/core/features/attendance/register";
import { cn } from "@bms-carvolf/ui/utils";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Monthly Register" };

const SUMS = ["P", "A", "LV", "HD", "Late", "OT", "%"] as const;

export default async function AttendanceRegisterPage({ searchParams }: PageProps<"/attendance/register">) {
  const ctx = await requireModule("attendance");
  await connection(); // "today" and late/absent days are relative to now
  const sp = await searchParams;
  const { header, rows, today } = await monthRegister(ctx.garage.id, monthParam(sp.month, dayIST(new Date())));
  const month = header[0]!.day.slice(0, 7);

  return (
    <>
      <PageHeader title="Attendance" description={`Register for ${monthLabel(month)}`} />
      <PageTabs
        tabs={attendanceTabs(ctx.access)}
        label="Attendance sections"
        actions={<ExportCsvButton href="/attendance/register/export" params={{ month }} access={ctx.access} module="attendance" />}
      />
      <TabsRow filters={<MonthSwitcher month={month} path="/attendance/register" maxMonth={today.slice(0, 7)} />}>
        <p className="mr-auto text-sm text-muted-foreground">Open a name to see and correct their days.</p>
      </TabsRow>
      <Card className="gap-0 py-0">
        {rows.length === 0 ? (
          <EmptyState icon={Users} title="No active staff yet." description="Add staff in Staff Management to keep their attendance." />
        ) : (
          <ScrollRegion label={`Attendance register, ${monthLabel(month)}`}>
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 z-10 min-w-48 bg-card">Staff</TableHead>
                  {header.map((d) => (
                    <TableHead
                      key={d.day}
                      className={cn("w-9 px-0.5 text-center leading-tight", d.off && "bg-muted/60", d.isToday && "text-primary")}
                      aria-label={d.day}
                    >
                      <span className="block tabular-nums">{d.n}</span>
                      <span className="block font-normal">{d.weekdayInitial}</span>
                    </TableHead>
                  ))}
                  {SUMS.map((s) => (
                    <TableHead key={s} className="px-2 text-right">
                      {s}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.staffId}>
                    <TableCell className="sticky left-0 z-10 bg-card py-2">
                      <Link href={`/attendance/calendar?staff=${r.staffId}&month=${month}`} className="text-sm font-medium hover:underline">
                        {r.name}
                      </Link>
                      <p className="text-muted-foreground">
                        <span className="font-mono">{r.employeeCode}</span>
                      </p>
                    </TableCell>
                    {r.cells.map((c, i) => (
                      <TableCell key={c.day} title={c.title} className={cn("px-0.5 py-2 text-center", header[i]!.off && "bg-muted/60")}>
                        <DayCode kind={c.kind} />
                        <span className="sr-only">{c.title}</span>
                      </TableCell>
                    ))}
                    <TableCell className="px-2 text-right tabular-nums">{r.summary.present}</TableCell>
                    <TableCell className="px-2 text-right tabular-nums">{r.summary.absent}</TableCell>
                    <TableCell className="px-2 text-right tabular-nums">{r.summary.leave}</TableCell>
                    <TableCell className="px-2 text-right tabular-nums">{r.summary.halfDay}</TableCell>
                    <TableCell className="px-2 text-right tabular-nums">{r.summary.late}</TableCell>
                    <TableCell className="px-2 text-right whitespace-nowrap tabular-nums">{durationLabel(r.summary.overtimeMinutes)}</TableCell>
                    <TableCell className="px-2 text-right font-medium tabular-nums">{r.summary.percent}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollRegion>
        )}
        <div className="border-t border-border px-5 py-3">
          <DayLegend />
        </div>
      </Card>
    </>
  );
}
