import Link from "next/link";
import { CallButton } from "@/components/carvolf/call-button";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { appointmentStatus } from "@bms-carvolf/core/config/status";
import type { AppointmentDetail, BookingCalendar } from "@bms-carvolf/core/features/appointments/queries";
import { workLines } from "@bms-carvolf/core/features/appointments/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { AppointmentActions } from "./appointment-actions";
import { Section } from "./section";

/** The selected appointment: what to do next, what it's for, the vehicle and how it was booked. */
export function AppointmentPanel({ data: a, now, calendar, otherBranch, can, arrive }: {
  data: AppointmentDetail;
  now: Date;
  calendar: BookingCalendar;
  otherBranch: string | null;
  can: { edit: boolean; customers: boolean; vehicles: boolean };
  arrive: { href: string; label: string } | null;
}) {
  const tag = appointmentStatus[a.status];
  const open = a.status === "requested" || a.status === "confirmed" ? a.status : null;
  const work = workLines(a);
  const moved = a.requestedFor.getTime() !== a.scheduledFor.getTime();
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1 pr-10">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">{formatDateTime(a.scheduledFor)}</h2>
          <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
        </div>
        <p className="text-sm text-muted-foreground">
          {can.customers && a.customerId ? (
            <Link href={`/customers/${a.customerId}`} {...NEW_TAB} className="underline">{a.contactName}</Link>
          ) : (
            a.contactName
          )}{" "}
          · <span className="tabular-nums">{formatMobile(a.contactPhone)}</span>
          {a.bookedVia === "customer_app" && " · Not verified"}
        </p>
        <div className="mt-2"><CallButton phone={a.contactPhone} name={a.contactName} /></div>
      </header>

      {open && (
        <Section title="Next Step">
          {can.edit ? (
            <AppointmentActions
              key={`${a.id}-${a.updatedAt.getTime()}`}
              id={a.id}
              name={a.contactName}
              status={open}
              scheduledFor={a.scheduledFor.toISOString()}
              due={a.scheduledFor <= now}
              calendar={calendar}
              arrive={arrive}
              otherBranch={otherBranch}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{open === "requested" ? "Waiting for someone to confirm the time." : "Waiting for the vehicle to arrive."}</p>
          )}
        </Section>
      )}

      <Section title="Work Needed">
        <ul className="flex flex-col gap-1 text-sm text-foreground">
          {work.map((w, i) => <li key={i} className="whitespace-pre-line">{w}</li>)}
        </ul>
      </Section>

      <Section title="Vehicle">
        <DetailList
          columns={2}
          items={[
            ["Registration", a.registrationNo ? <span key="r" className="font-mono">{a.registrationNo}</span> : null],
            ["Vehicle", a.vehicleName],
            ["In Your Garage", a.vehicleOnFile ? (can.vehicles ? <Link key="v" href={`/vehicles/${a.vehicleOnFile.id}`} {...NEW_TAB} className="underline">{a.vehicleOnFile.make} {a.vehicleOnFile.model}</Link> : "Yes") : "Not yet"],
            ["Owner on Record", a.vehicleOnFile?.customerName],
          ]}
        />
      </Section>

      <Section title="Booking">
        <DetailList
          columns={2}
          items={[
            ["Booked", formatDateTime(a.createdAt)],
            ["Booked By", a.bookedVia === "customer_app" ? "CarVolf app" : a.bookedBy],
            ...(moved ? ([["Asked For", formatDateTime(a.requestedFor)]] as [string, React.ReactNode][]) : []),
            ...(a.closedAt ? ([[tag.label, formatDateTime(a.closedAt)]] as [string, React.ReactNode][]) : []),
            ...(a.jobNumber ? ([["Job ID", <span key="j" className="font-mono">{a.jobNumber}</span>]] as [string, React.ReactNode][]) : []),
          ]}
        />
        {a.closedReason && (
          <div>
            <p className="text-xs text-muted-foreground">Reason</p>
            <p className="mt-0.5 text-sm text-foreground">{a.closedReason}</p>
          </div>
        )}
        {a.notes && (
          <div>
            <p className="text-xs text-muted-foreground">Notes</p>
            <p className="mt-0.5 text-sm whitespace-pre-line text-foreground">{a.notes}</p>
          </div>
        )}
      </Section>
    </div>
  );
}
