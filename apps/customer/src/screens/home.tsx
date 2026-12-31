"use client";

import Link from "next/link";
import { Phone, Plus } from "lucide-react";
import { AppointmentCard } from "@/components/records";
import { Empty, Initials, Loadable, Plate, SectionTitle } from "@/components/ui";
import { api, useLoad, useSession } from "@/data/api";
import { upcoming } from "@/lib/appointment";
import { carName } from "@/lib/cars";
import { placeLine } from "@/lib/garage";

export function Home() {
  const session = useSession();
  const home = useLoad("home", async () => {
    const [vehicles, appointments, garage] = await Promise.all([api.vehicles(), api.appointments(), api.yourGarage()]);
    return { car: vehicles[0], next: upcoming(appointments)[0], garage };
  });
  const name = session?.state === "signed_in" ? session.customer.name : "";
  const car = home.data?.car;
  const book = home.data?.garage ? `/garages/${home.data.garage.id}/book` : "/garages";
  return (
    <>
      <section className="bg-brand px-5 pb-6 pt-7 lg:mx-10 lg:mt-9 lg:rounded-[24px] lg:p-8">
        <h1 className="mb-5 text-[24px] font-bold leading-[30px] lg:text-[30px] lg:leading-9">{name}</h1>
        <div className="lg:flex lg:items-end lg:justify-between lg:gap-8">
          {!home.data ? <div className="h-[142px] rounded-card bg-surface lg:w-[380px]" />
            : car ? (
              <Link href="/account" className="block rounded-card bg-surface p-4 lg:w-[380px]">
                <h2 className="text-[19px] leading-[26px]">{carName(car)}</h2>
                <p className="mb-3.5 text-soft">{[car.fuel, car.year].filter(Boolean).join(", ")}</p>
                <Plate registration={car.registration} size={25} />
              </Link>
            ) : (
              <div className="rounded-card bg-surface p-4 lg:w-[380px]">
                <h2 className="text-[19px] leading-[26px]">Add your car</h2>
                <p className="mb-4 text-soft">You need one to book a service.</p>
                <Link href="/vehicles/new" className="btn btn-outline"><Plus aria-hidden size={18} />Add Vehicle</Link>
              </div>
            )}
          <Link href={book} className="btn mt-4 hidden bg-ink! px-9! text-surface! lg:inline-flex">Book Service</Link>
        </div>
      </section>
      <div className="px-5 pt-5 lg:px-10 lg:pt-1">
        <Link href={book} className="btn w-full lg:hidden">Book Service</Link>
        <Loadable of={home}>
          {({ next, garage }) => (
            <div className="grid items-start lg:grid-cols-2 lg:gap-6">
              <section>
                <SectionTitle>Next Appointment</SectionTitle>
                {next ? <AppointmentCard a={next} /> : <Empty title="No upcoming appointment">Book a service and it shows here with its status.</Empty>}
              </section>
              {garage && (
                <section>
                  <SectionTitle>Your Garage</SectionTitle>
                  <div className="card flex items-center gap-3.5">
                    <Link href={`/garages/${garage.id}`} className="flex min-w-0 flex-1 items-center gap-3.5">
                      <Initials name={garage.name} />
                      <span className="min-w-0"><b className="block font-semibold">{garage.name}</b><span className="text-soft">{placeLine(garage.area, garage.city)}</span></span>
                    </Link>
                    {garage.phone && <a href={`tel:${garage.phone}`} aria-label={`Call ${garage.name}`} className="grid size-12 shrink-0 place-items-center rounded-full border border-line-strong hover:bg-canvas"><Phone aria-hidden size={20} /></a>}
                  </div>
                </section>
              )}
            </div>
          )}
        </Loadable>
      </div>
    </>
  );
}
