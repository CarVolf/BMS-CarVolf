"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { Page } from "@/components/shell";
import { ChipGroup, Empty, ErrorText, Loadable, PageTitle, Plate, SectionTitle, SelectField } from "@/components/ui";
import { api, useAction, useLoad } from "@/data/api";
import type { Garage, Vehicle } from "@/data/types";
import { carName } from "@/lib/cars";
import { formatPrice } from "@/lib/format";
import { bookingDays, bookingTimes, isOpenOn, visiblePrice } from "@/lib/garage";
import { dayNumber, dayOf, formatDate, formatTime, indiaNow, weekday } from "@/lib/time";
import { displayRegistration, PROBLEM_MAX, problemError } from "@/lib/validation";

export function BookService({ id }: { id: string }) {
  const loaded = useLoad(id, async () => {
    const [garage, vehicles] = await Promise.all([api.garage(id), api.vehicles()]);
    return { garage, vehicles };
  });
  return (
    <Page narrow>
      <PageTitle title="Book Service" back={{ href: `/garages/${id}`, label: loaded.data?.garage.name ?? "the garage" }} />
      <Loadable of={loaded}>
        {({ garage, vehicles }) => vehicles.length ? <Form garage={garage} vehicles={vehicles} /> : (
          <Empty title="Add your car first" action={<Link href={`/vehicles/new?garage=${garage.id}`} className="btn">Add Vehicle</Link>}>{garage.name} needs to know which car is coming in.</Empty>
        )}
      </Loadable>
    </Page>
  );
}

function Form({ garage, vehicles }: { garage: Garage; vehicles: Vehicle[] }) {
  const router = useRouter();
  const problemId = useId();
  const [days] = useState(() => bookingDays(dayOf(indiaNow())));
  const times = bookingTimes(garage.hours);
  const [vehicleId, setVehicleId] = useState(vehicles[0].id);
  const [services, setServices] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  const [day, setDay] = useState(() => days.find((d) => isOpenOn(garage.hours, d)) ?? null);
  const [time, setTime] = useState(times[0]);
  const [workError, setWorkError] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const vehicle = vehicles.find((v) => v.id === vehicleId) ?? vehicles[0];

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const wrong = garage.services.length ? (services.length ? null : "Choose at least one service.") : problemError(problem);
        setWorkError(wrong);
        if (wrong || !day) return;
        let made = "";
        const sent = await run(async () => {
          made = (await api.requestAppointment({ garageId: garage.id, vehicleId: vehicle.id, serviceIds: services, problem, preferredTime: `${day}T${time}` })).id;
        });
        if (sent) router.replace(`/appointments/${made}`);
      }}
    >
      <div className="card flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-[16px]">{carName(vehicle)}</h2><p className="text-soft">{garage.name}, {garage.area}</p></div>
        <Plate registration={vehicle.registration} size={18} />
      </div>
      {vehicles.length > 1 && (
        <div className="mt-4"><SelectField label="Vehicle" placeholder="Choose a vehicle" value={vehicle.id} onChange={setVehicleId} options={vehicles.map((v) => ({ value: v.id, label: `${carName(v)}, ${displayRegistration(v.registration)}` }))} /></div>
      )}

      {garage.services.length ? (
        <fieldset aria-describedby={workError ? problemId : undefined}>
          <legend className="contents"><SectionTitle>What does it need?</SectionTitle></legend>
          <div className="card divide-y divide-line py-0!">
            {garage.services.map((s) => {
              const on = services.includes(s.id);
              const price = visiblePrice(garage, s);
              return (
                <label key={s.id} className="tick flex min-h-[56px] items-center gap-3 rounded-md py-2">
                  <span className="flex-1 font-semibold">{s.name}</span>
                  {price !== null && <span className="num text-soft">{formatPrice(price)}</span>}
                  <input type="checkbox" className="sr-only" checked={on} onChange={() => { setServices(on ? services.filter((x) => x !== s.id) : [...services, s.id]); setWorkError(null); }} />
                  <span aria-hidden className={`grid size-6 place-items-center rounded-md border ${on ? "border-ink bg-brand" : "border-line-strong"}`}>{on && <Check size={16} strokeWidth={3} />}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <>
          <h2 className="mb-2.5 mt-7 text-[16px]"><label htmlFor={`${problemId}-t`}>What is the problem?</label></h2>
          <textarea id={`${problemId}-t`} rows={4} maxLength={PROBLEM_MAX} value={problem} aria-invalid={workError ? true : undefined} aria-describedby={workError ? problemId : undefined} onChange={(e) => { setProblem(e.target.value); setWorkError(null); }}
            placeholder="The clutch slips when I start on a slope" className="w-full rounded-[24px] border border-line-strong px-5 py-3.5 text-[16px] outline-none placeholder:text-soft focus:border-ink focus:ring-3 focus:ring-brand" />
        </>
      )}
      <ErrorText id={problemId}>{workError}</ErrorText>

      <SectionTitle>Day</SectionTitle>
      <div className="-mx-5 overflow-x-auto px-5 py-1 lg:mx-0 lg:px-0">
        <ChipGroup legend="Day" hideLegend name="day" value={day} onChange={setDay} className="flex gap-2 lg:flex-wrap" options={days.map((d) => {
          const open = isOpenOn(garage.hours, d);
          return { value: d, tall: true, disabled: !open, label: <><span className="sr-only">{`${weekday(d)} ${formatDate(d)}${open ? "" : ", closed"}`}</span><span aria-hidden className="text-[13px] leading-4">{weekday(d).slice(0, 3)}</span><b aria-hidden className="num text-[19px] leading-6">{dayNumber(d)}</b></> };
        })} />
      </div>
      <SectionTitle>Preferred Time</SectionTitle>
      <ChipGroup legend="Preferred Time" hideLegend name="time" value={time} onChange={setTime} options={times.map((t) => ({ value: t, label: formatTime(t) }))} />

      <p className="mt-6 text-[14px] leading-5 text-soft">{garage.name} will see your name, mobile number and this car, then confirm the time.</p>
      <ErrorText>{error}</ErrorText>
      <button className="btn mt-4 w-full sm:w-auto sm:min-w-[260px]" disabled={busy || !day}>{busy ? "Sending Request" : "Send Request"}</button>
    </form>
  );
}
