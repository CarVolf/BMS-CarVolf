"use client";

import Link from "next/link";
import { Check, Clock, MapPin, Search, X } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { CallAndDirections, GarageCard } from "@/components/records";
import { Page } from "@/components/shell";
import { ChipGroup, Empty, ErrorText, Initials, Loadable, PageTitle, SectionTitle } from "@/components/ui";
import { api, useAction, useLoad } from "@/data/api";
import { CATEGORIES, type Category, type Garage } from "@/data/types";
import { formatDuration, formatPrice } from "@/lib/format";
import { hoursLines, openStatus, placeLine, visiblePrice } from "@/lib/garage";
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
      <Loadable of={loaded}>{(g) => <Details g={g} />}</Loadable>
    </Page>
  );
}

function Details({ g }: { g: Garage }) {
  const [branchId, setBranchId] = useState(g.branchId);
  const at = g.branches.find((b) => b.id === branchId) ?? g.branches[0];
  const services = g.services.filter((s) => at.serviceIds.includes(s.id));
  const address = placeLine(at.address, at.area, [at.city, at.pincode].filter(Boolean).join(" "));
  return (
    <div className="grid items-start gap-x-8 lg:grid-cols-[1fr_340px]">
      <div>
        {g.branches.length > 1 && (
          <div className="mb-4"><ChipGroup legend="Branch" name="branch" value={at.id} onChange={setBranchId} options={g.branches.map((b) => ({ value: b.id, label: b.name }))} /></div>
        )}
        <div className="card">
          <div className="flex items-center gap-3.5 pb-4"><Initials name={g.name} large /><div><p className="font-semibold">{placeLine(at.area, at.city)}</p><p className="text-soft">{g.offers}</p></div></div>
          <div className="flex gap-3 border-t border-line py-3.5">
            <Clock aria-hidden size={20} className="mt-0.5 shrink-0" />
            <div><h2 className="text-[15px]">{openStatus({ hours: at.hours, holidays: g.holidays }, indiaNow())}</h2>{hoursLines(at.hours).map((l) => <p key={l} className="text-soft">{l}</p>)}</div>
          </div>
          {address && <div className="flex gap-3 border-t border-line pt-3.5"><MapPin aria-hidden size={20} className="mt-0.5 shrink-0" /><h2 className="text-[15px]">{address}</h2></div>}
        </div>
        <SectionTitle>Services</SectionTitle>
        {services.length ? (
          <>
            <ul className="card divide-y divide-line py-1!">
              {services.map((s) => {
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
        ) : <div className="card">{g.offers && <p>{g.offers}</p>}<p className="text-soft">Describe the problem when you book, and the garage takes it from there.</p></div>}
      </div>
      <div className="mt-6 space-y-3 lg:sticky lg:top-9 lg:mt-0">
        <Link href={`/garages/${g.id}/book${at.id === g.branchId ? "" : `?branch=${at.id}`}`} className="btn w-full">Book Service</Link>
        <CallAndDirections phone={at.phone} place={placeLine(g.name, address)} />
        <Register g={g} />
      </div>
    </div>
  );
}

/** For someone who wants the garage to know them before their first booking. */
function Register({ g }: { g: Garage }) {
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  if (done) return <p role="status" className="flex items-start gap-2 px-2 text-good"><Check aria-hidden size={20} className="mt-0.5 shrink-0" />{g.name} has your name and mobile number.</p>;
  return (
    <div>
      <button type="button" className="btn btn-outline w-full" disabled={busy} onClick={async () => { if (await run(() => api.registerWithGarage(g.id))) setDone(true); }}>{busy ? "Registering" : "Register With This Garage"}</button>
      <p className="mt-2 px-2 text-[13px] leading-5 text-soft">Shares your name and mobile number with them, without booking.</p>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
