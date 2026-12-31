"use client";

import { useCallback, useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, UserRoundCheck } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { appointmentStatus, registrationStatus } from "@bms-carvolf/core/config/status";
import type { AppointmentListRow, RegistrationRow } from "@bms-carvolf/core/features/appointments/queries";
import type { AppointmentTab, RegistrationTab } from "@bms-carvolf/core/features/appointments/schemas";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { cn } from "@bms-carvolf/ui/utils";
import { formatDateTime } from "@bms-carvolf/utils/format";

/** Opens a row in the panel beside the list, keeping the filters. */
function useSelect(param: string) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params);
      next.set(param, id);
      return `${pathname}?${next.toString()}`;
    },
    [param, params, pathname],
  );
  return { hrefFor, select: (id: string) => router.replace(hrefFor(id), { scroll: false }) };
}

function RowLink({ href, selected, className, children }: { href: string; selected: boolean; className?: string; children: React.ReactNode }) {
  return (
    <Link href={href} replace scroll={false} aria-current={selected ? "true" : undefined} className={cn("hover:underline", selected && "font-semibold text-primary", className)}>
      {children}
    </Link>
  );
}

const apt = columnHelper<AppointmentListRow>();
const EMPTY_APPOINTMENTS: Record<AppointmentTab, { title: string; description: string }> = {
  upcoming: { title: "No upcoming appointments", description: "Book the next caller with New Appointment, or confirm a request." },
  requests: { title: "No requests waiting", description: "Requests from the CarVolf app wait here until you confirm the time." },
  past: { title: "No past appointments", description: "Visits that arrived, were cancelled or didn't turn up are listed here." },
};

export function AppointmentsTable({ rows, tab, selectedId, filtered }: { rows: AppointmentListRow[]; tab: AppointmentTab; selectedId: string | null; filtered: boolean }) {
  const { hrefFor, select } = useSelect("appointment");
  const columns: Columns<AppointmentListRow> = useMemo(
    () => [
      apt.accessor("scheduledFor", {
        header: "Day and Time",
        cell: ({ row }) => (
          <RowLink href={hrefFor(row.original.id)} selected={row.original.id === selectedId} className="whitespace-nowrap tabular-nums">
            <time dateTime={row.original.scheduledFor}>{formatDateTime(row.original.scheduledFor)}</time>
          </RowLink>
        ),
      }),
      apt.accessor("name", {
        header: "Customer",
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="text-sm font-medium">{row.original.name}</div>
            <div className="text-xs tabular-nums text-muted-foreground">{formatMobile(row.original.phone)}</div>
          </div>
        ),
      }),
      apt.accessor("registrationNo", {
        header: "Vehicle",
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="text-sm">{row.original.vehicleName ?? "—"}</div>
            {row.original.registrationNo && <div className="font-mono text-xs whitespace-nowrap text-muted-foreground">{row.original.registrationNo}</div>}
          </div>
        ),
      }),
      apt.accessor("work", { header: "Work Needed", cell: ({ row }) => <span className="line-clamp-2 max-w-64 text-sm text-muted-foreground">{row.original.work || "—"}</span> }),
      apt.accessor("status", {
        header: "Status",
        cell: ({ row }) => {
          const t = appointmentStatus[row.original.status];
          return <StatusBadge tone={t.color}>{t.label}</StatusBadge>;
        },
      }),
    ],
    [hrefFor, selectedId],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => select(r.id)}
      caption="Appointments"
      meta={{ work: { className: "hidden lg:table-cell" }, registrationNo: { className: "hidden md:table-cell" } }}
      empty={
        filtered ? (
          <EmptyState icon={CalendarDays} title="No appointments match" description="Try a customer name, mobile number or registration, or another tab." action={<ClearFiltersButton keep={["tab"]} />} />
        ) : (
          <EmptyState icon={CalendarDays} {...EMPTY_APPOINTMENTS[tab]} />
        )
      }
    />
  );
}

const reg = columnHelper<RegistrationRow>();

export function RegistrationsTable({ rows, tab, selectedId, filtered }: { rows: RegistrationRow[]; tab: RegistrationTab; selectedId: string | null; filtered: boolean }) {
  const { hrefFor, select } = useSelect("registration");
  const columns: Columns<RegistrationRow> = useMemo(
    () => [
      reg.accessor("name", {
        header: "Customer",
        cell: ({ row }) => (
          <div className="min-w-0">
            <RowLink href={hrefFor(row.original.id)} selected={row.original.id === selectedId} className="text-sm font-medium">{row.original.name}</RowLink>
            <div className="text-xs tabular-nums text-muted-foreground">{formatMobile(row.original.phone)}</div>
          </div>
        ),
      }),
      reg.accessor("registrationNo", {
        header: "Vehicle",
        cell: ({ row }) =>
          row.original.registrationNo ? (
            <div className="min-w-0">
              <div className="text-sm">{row.original.make} {row.original.model}</div>
              <div className="font-mono text-xs whitespace-nowrap text-muted-foreground">{row.original.registrationNo}</div>
            </div>
          ) : "—",
      }),
      reg.accessor("customerName", {
        header: "Your Customer",
        cell: ({ row }) => (row.original.customerName ? <span className="text-sm">{row.original.customerName} <span className="font-mono text-xs text-muted-foreground">{row.original.customerCode}</span></span> : "—"),
      }),
      reg.accessor("createdAt", { header: "Registered", cell: ({ row }) => <time dateTime={row.original.createdAt} className="whitespace-nowrap tabular-nums">{formatDateTime(row.original.createdAt)}</time> }),
      reg.accessor("status", {
        header: "Status",
        cell: ({ row }) => {
          const t = registrationStatus[row.original.status];
          return <StatusBadge tone={t.color}>{t.label}</StatusBadge>;
        },
      }),
    ],
    [hrefFor, selectedId],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => select(r.id)}
      caption="Registrations from the CarVolf app"
      meta={{ customerName: { className: tab === "new" ? "hidden" : "hidden md:table-cell" }, createdAt: { className: "hidden md:table-cell" } }}
      empty={
        filtered ? (
          <EmptyState icon={UserRoundCheck} title="No registrations match" description="Try a customer name or mobile number, or the other tab." action={<ClearFiltersButton keep={["tab"]} />} />
        ) : tab === "new" ? (
          <EmptyState icon={UserRoundCheck} title="No new registrations" description="Car owners who choose your garage in the CarVolf app wait here until you accept them." />
        ) : (
          <EmptyState icon={UserRoundCheck} title="No one accepted yet" description="Registrations you accept are listed here with the customer record they're linked to." />
        )
      }
    />
  );
}
