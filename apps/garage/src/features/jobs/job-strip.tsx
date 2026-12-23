import Link from "next/link";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { jobStage } from "@bms-carvolf/core/config/status";
import { formatKm } from "@bms-carvolf/utils/format";
import type { JobSummary } from "@bms-carvolf/core/features/jobs/queries";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { CallButton } from "@/components/carvolf/call-button";
import { BROUGHT_BY_LABELS, type BroughtByRelation } from "@bms-carvolf/core/features/job-sheets/create-schema";

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/**
 * One-line visit header shared by inspection, estimate and job card pages:
 * Job ID · vehicle · customer · odometer · fuel · stage. With `call`, it also shows the customer's
 * mobile and a Call button (job card, a tablet screen), and the same for whoever brought the car
 * when that is someone else with another number. With two buttons each names its person.
 */
export function JobStrip({
  job,
  showStage = true,
  call = false,
  open = { vehicle: true, customer: true },
}: {
  job: JobSummary;
  showStage?: boolean;
  call?: boolean;
  /** Which records this person may open; the others show as text. */
  open?: { vehicle: boolean; customer: boolean };
}) {
  const tag = jobStage[job.stage];
  const bb = job.broughtBy;
  const visitor = call && bb?.phone && bb.phone !== job.customer.phone ? { name: bb.name, phone: bb.phone, relation: bb.relation } : null;
  const both = visitor != null && !!job.customer.phone;
  const items: [string, React.ReactNode][] = [
    ["Job ID", <span key="j" className="font-mono">{job.jobNumber}</span>],
    [
      "Vehicle",
      open.vehicle ? (
        <Link key="v" href={`/vehicles/${job.vehicle.id}`} {...NEW_TAB} className="hover:underline">
          {job.vehicle.make} {job.vehicle.model} · <span className="font-mono">{job.vehicle.registrationNo}</span>
        </Link>
      ) : (
        <span key="v">
          {job.vehicle.make} {job.vehicle.model} · <span className="font-mono">{job.vehicle.registrationNo}</span>
        </span>
      ),
    ],
    [
      "Customer",
      open.customer ? (
        <Link key="c" href={`/customers/${job.customer.id}`} {...NEW_TAB} className="hover:underline">
          {job.customer.name}
        </Link>
      ) : (
        job.customer.name
      ),
    ],
    ...(call && job.customer.phone ? ([["Mobile", <span key="m" className="tabular-nums">{formatMobile(job.customer.phone)}</span>]] as [string, React.ReactNode][]) : []),
    ...(visitor
      ? ([
          [
            "Brought By",
            <span key="b">
              {visitor.name}
              {visitor.relation ? ` (${BROUGHT_BY_LABELS[visitor.relation as BroughtByRelation] ?? visitor.relation})` : ""} ·{" "}
              <span className="tabular-nums">{formatMobile(visitor.phone)}</span>
            </span>,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ["Odometer", job.odometerIn != null ? formatKm(job.odometerIn) : "—"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-5 py-3">
      <dl className="flex flex-1 flex-wrap gap-x-6 gap-y-2">
        {items.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {call && (
        <div className="flex flex-wrap gap-2">
          <CallButton phone={job.customer.phone} name={job.customer.name} label={both ? `Call ${firstName(job.customer.name)}` : "Call"} size="lg" />
          {visitor && <CallButton phone={visitor.phone} name={visitor.name} label={both ? `Call ${firstName(visitor.name)}` : "Call"} size="lg" />}
        </div>
      )}
      {showStage && <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>}
    </div>
  );
}
