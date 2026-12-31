import Link from "next/link";
import { CallButton } from "@/components/carvolf/call-button";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { registrationStatus } from "@bms-carvolf/core/config/status";
import type { RegistrationDetail } from "@bms-carvolf/core/features/appointments/queries";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { RegistrationActions } from "./registration-actions";
import { Section } from "./section";

export function RegistrationPanel({ data: r, can }: { data: RegistrationDetail; can: { edit: boolean; createCustomer: boolean; findCustomer: boolean; customers: boolean } }) {
  const tag = registrationStatus[r.status];
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1 pr-10">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">{r.name}</h2>
          <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
        </div>
        <p className="text-sm text-muted-foreground"><span className="tabular-nums">{formatMobile(r.phone)}</span> · Not verified</p>
        <div className="mt-2"><CallButton phone={r.phone} name={r.name} /></div>
      </header>
      {r.status === "requested" && (
        <Section title="Next Step">
          {can.edit ? <RegistrationActions key={r.id} id={r.id} name={r.name} matches={r.matches} can={can} /> : <p className="text-sm text-muted-foreground">Waiting for someone to accept it.</p>}
        </Section>
      )}
      <Section title="Details">
        <DetailList
          columns={2}
          items={[
            ["Registered", formatDateTime(r.createdAt)],
            ...(r.decidedAt ? ([["Accepted", formatDateTime(r.decidedAt)]] as [string, React.ReactNode][]) : []),
            ...(r.customer ? ([["Your Customer", can.customers ? <Link key="c" href={`/customers/${r.customer.id}`} {...NEW_TAB} className="underline">{r.customer.name}</Link> : r.customer.name]] as [string, React.ReactNode][]) : []),
          ]}
        />
        {r.status === "linked" && !r.customer && <p className="text-sm text-warning-text">The customer record this was linked to no longer exists, so they see nothing from your garage.</p>}
      </Section>
      {r.car && (
        <Section title="Vehicle">
          <DetailList
            columns={2}
            items={[
              ["Registration", <span key="r" className="font-mono">{r.car.registrationNo}</span>],
              ["Vehicle", `${r.car.make} ${r.car.model}`],
              ["In Your Garage", r.vehicleOnFile ? "Yes" : "Not yet"],
              ["Owner on Record", r.vehicleOnFile?.customerName],
            ]}
          />
        </Section>
      )}
    </div>
  );
}
