"use client";

import Link from "next/link";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { AppointmentCard, CallAndDirections } from "@/components/records";
import { Page } from "@/components/shell";
import { Confirm, Empty, Loadable, PageTitle, Plate, SectionTitle, SelectField } from "@/components/ui";
import { api, sampleApi, useAction, useLoad } from "@/data/api";
import { CANCEL_REASONS, type Appointment, type CancelReason } from "@/data/types";
import { canBecome, past, STATUS_LABEL, timeFor, timeline, upcoming, workOf } from "@/lib/appointment";
import { placeLine } from "@/lib/garage";
import { formatWeekdayTime } from "@/lib/time";

export function Appointments() {
  const loaded = useLoad("appointments", () => api.appointments());
  return (
    <Page>
      <PageTitle title="Appointments" />
      <Loadable of={loaded}>
        {(all) => {
          const next = upcoming(all);
          const old = past(all);
          return (
            <>
              <h2 className="mb-2.5 text-[16px]">Upcoming</h2>
              {next.length ? <div className="grid gap-3 lg:grid-cols-2">{next.map((a) => <AppointmentCard key={a.id} a={a} />)}</div>
                : <Empty title="No upcoming appointments" action={<Link href="/garages" className="btn">Find a Garage</Link>}>Choose a garage and send it a request.</Empty>}
              {old.length > 0 && <><SectionTitle>Past</SectionTitle><div className="grid gap-3 lg:grid-cols-2">{old.map((a) => <AppointmentCard key={a.id} a={a} />)}</div></>}
            </>
          );
        }}
      </Loadable>
    </Page>
  );
}

export function AppointmentDetails({ id }: { id: string }) {
  const loaded = useLoad(id, () => api.appointment(id), 30_000);
  return (
    <Page>
      <PageTitle title="Appointment" back={{ href: "/appointments", label: "Appointments" }} />
      <Loadable of={loaded}>{(a) => <Details a={a} />}</Loadable>
    </Page>
  );
}

const HEADING: Record<Appointment["status"], string> = {
  requested: "Requested for", confirmed: "Confirmed for", checked_in: "Checked in for", declined: "Declined for", cancelled: "Cancelled for", no_show: "Missed on",
};

function Details({ a }: { a: Appointment }) {
  const live = canBecome(a.status, "cancelled");
  return (
    <div className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[1fr_340px]">
      <div>
        <section aria-live="polite" className={`rounded-card p-5 ${live ? "bg-brand" : "bg-muted"}`}>
          <p className="font-medium">{HEADING[a.status]}</p>
          <h2 className="num text-[28px] font-bold leading-9">{formatWeekdayTime(timeFor(a))}</h2>
          <p className="mt-1">{placeLine(a.garage.name, a.garage.area)}</p>
        </section>
        <ol aria-label="Progress" className="mt-6 px-1">
          {timeline(a).map((s, i, all) => (
            <li key={s.title} aria-current={s.state === "current" ? "step" : undefined} className="relative flex min-h-[60px] gap-3.5 last:min-h-0">
              {i < all.length - 1 && <span aria-hidden className={`absolute bottom-1 left-[13px] top-8 border-l-2 ${s.state === "done" ? "border-ink" : "border-dashed border-line-strong"}`} />}
              <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full ${s.state === "done" ? "bg-ink text-brand" : s.state === "current" ? "border-[7px] border-ink bg-brand" : s.state === "stopped" ? "bg-bad text-surface" : "border-2 border-line-strong"}`}>
                {s.state === "done" && <Check size={16} strokeWidth={3} />}
                {s.state === "stopped" && <X size={16} strokeWidth={3} />}
              </span>
              <div className="pb-3"><h3 className={`leading-7 ${s.state === "next" ? "text-soft" : ""}`}>{s.title}</h3>{s.detail && <p className="text-soft">{s.detail}</p>}</div>
            </li>
          ))}
        </ol>
      </div>
      <div className="space-y-3">
        <div className="card">
          <h2 className="text-[16px]">{a.vehicle.name}</h2>
          <p className="mb-3 text-soft">{workOf(a)}</p>
          <Plate registration={a.vehicle.registration} size={20} />
          {a.problem && <p className="mt-3 whitespace-pre-line break-words border-t border-line pt-3">{a.problem}</p>}
        </div>
        <CallAndDirections phone={a.garage.phone} place={placeLine(a.garage.name, a.garage.address, a.garage.area, a.garage.city)} />
        {live ? <CancelButton a={a} /> : <Link href={`/garages/${a.garage.id}/book`} className="btn w-full">Book Again</Link>}
        <SampleControls a={a} />
      </div>
    </div>
  );
}

function CancelButton({ a }: { a: Appointment }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CancelReason | "">("");
  const [missing, setMissing] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="min-h-11 w-full rounded-full font-semibold text-bad hover:bg-bad-soft" onClick={() => setOpen(true)}>Cancel Appointment</button>
      <Confirm open={open} onOpenChange={setOpen} title="Cancel this appointment?" text={`${a.garage.name} is told that you're not coming on ${formatWeekdayTime(timeFor(a))}.`} keep="Keep It" confirm={busy ? "Cancelling" : "Cancel Appointment"} busy={busy} error={error}
        onConfirm={async () => {
          if (!reason) return setMissing(true);
          if (await run(() => api.cancelAppointment(a.id, reason))) setOpen(false);
        }}>
        <SelectField label="Reason" placeholder="Choose a reason" options={CANCEL_REASONS} value={reason} error={missing && !reason ? "Choose a reason." : null} onChange={(v) => setReason(v as CancelReason)} />
      </Confirm>
    </>
  );
}

/** Plays the garage's side. Shown only while the app runs on sample data. */
function SampleControls({ a }: { a: Appointment }) {
  const replies = (["confirmed", "declined", "checked_in", "no_show"] as const).filter((s) => canBecome(a.status, s));
  if (!sampleApi || !replies.length) return null;
  return (
    <div className="rounded-card border border-dashed border-line-strong p-4">
      <h2 className="text-[14px]">Sample Controls</h2>
      <p className="mb-3 text-[13px] leading-5 text-soft">Reply as the garage to see what the customer sees.</p>
      <div className="flex flex-wrap gap-2">{replies.map((s) => <button key={s} type="button" className="chip" onClick={() => sampleApi?.garageResponds(a.id, s)}>{STATUS_LABEL[s]}</button>)}</div>
    </div>
  );
}
