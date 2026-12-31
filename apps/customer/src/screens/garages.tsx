"use client";

import Link from "next/link";
import { Clock, MapPin, Search, X } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { CallAndDirections, GarageCard } from "@/components/records";
import { Page } from "@/components/shell";
import { ChipGroup, Empty, Initials, Loadable, PageTitle, SectionTitle } from "@/components/ui";
import { api, useLoad } from "@/data/api";
import { CATEGORIES, type Category } from "@/data/types";
import { formatDuration, formatPrice } from "@/lib/format";
import { hoursSummary, openStatus, visiblePrice } from "@/lib/garage";
import { indiaNow } from "@/lib/time";

export function FindGarage() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "All">("All");
  const q = useDeferredValue(query.trim());
  const found = useLoad(`${category}|${q}`, () => api.searchGarages(q, category === "All" ? null : category));
  return (
    <Page>
      <PageTitle title="Find a Garage" />
      <div role="search" className="field max-w-[560px]">
        <Search aria-hidden size={20} className="shrink-0" />
        <input type="text" aria-label="City, area, pincode or garage name" placeholder="City, area or pincode" value={query} maxLength={60} onChange={(e) => setQuery(e.target.value)} />
        {query && <button type="button" aria-label="Clear search" className="-mr-3 grid size-10 place-items-center rounded-full" onClick={() => setQuery("")}><X aria-hidden size={20} /></button>}
      </div>
      <div className="-mx-5 my-4 overflow-x-auto px-5 py-1 lg:mx-0 lg:px-0">
        <ChipGroup legend="Type of work" hideLegend name="category" value={category} onChange={setCategory} className="flex gap-2" options={(["All", ...CATEGORIES] as const).map((c) => ({ value: c, label: c }))} />
      </div>
      <h2 className="sr-only">Results</h2>
      <Loadable of={found} rows={3}>
        {(list) => list.length ? (
          <>
            <p role="status" className="mb-3 text-soft">{list.length === 1 ? "1 garage takes" : `${list.length} garages take`} bookings</p>
            <div className="grid gap-3 lg:grid-cols-2">{list.map((g) => <GarageCard key={g.id} g={g} />)}</div>
          </>
        ) : (
          <Empty title="No garages found" action={<button type="button" className="btn btn-outline" onClick={() => { setQuery(""); setCategory("All"); }}>Show All Garages</button>}>
            No garage taking bookings matches this search. Try a nearby city or another type of work.
          </Empty>
        )}
      </Loadable>
    </Page>
  );
}

export function GarageDetails({ id }: { id: string }) {
  const loaded = useLoad(id, () => api.garage(id));
  return (
    <Page>
      <PageTitle title={loaded.data?.name ?? "Garage"} back={{ href: "/garages", label: "Garages" }} />
      <Loadable of={loaded}>
        {(g) => (
          <div className="grid items-start gap-x-8 lg:grid-cols-[1fr_340px]">
            <div>
              <div className="card">
                <div className="flex items-center gap-3.5 pb-4"><Initials name={g.name} large /><div><p className="font-semibold">{g.area}, {g.city}</p><p className="text-soft">{g.offers}</p></div></div>
                <div className="flex gap-3 border-t border-line py-3.5"><Clock aria-hidden size={20} className="mt-0.5 shrink-0" /><div><h2 className="text-[15px]">{openStatus(g.hours, indiaNow())}</h2><p className="text-soft">{hoursSummary(g.hours)}</p></div></div>
                <div className="flex gap-3 border-t border-line pt-3.5"><MapPin aria-hidden size={20} className="mt-0.5 shrink-0" /><div><h2 className="text-[15px]">{g.address}</h2><p className="text-soft">{g.area}, {g.city} {g.pincode}</p></div></div>
              </div>
              <SectionTitle>Services</SectionTitle>
              {g.services.length ? (
                <>
                  <ul className="card divide-y divide-line py-1!">
                    {g.services.map((s) => {
                      const price = visiblePrice(g, s);
                      return (
                        <li key={s.id} className="flex items-center justify-between gap-4 py-3">
                          <div><h3>{s.name}</h3><p className="text-soft">{formatDuration(s.minutes)}</p></div>
                          {price !== null && <span className="num font-semibold">{formatPrice(price)}</span>}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-3 text-[13px] leading-5 text-soft">{g.showPrices ? "Prices may vary after the garage checks your car." : "The garage gives you a price after it checks your car."}</p>
                </>
              ) : <div className="card"><p>{g.offers}</p><p className="text-soft">Describe the problem when you book, and the garage takes it from there.</p></div>}
            </div>
            <div className="mt-6 space-y-3 lg:sticky lg:top-9 lg:mt-0">
              <Link href={`/garages/${g.id}/book`} className="btn w-full">Book Service</Link>
              <CallAndDirections phone={g.phone} place={`${g.name}, ${g.address}, ${g.area}, ${g.city} ${g.pincode}`} />
            </div>
          </div>
        )}
      </Loadable>
    </Page>
  );
}
