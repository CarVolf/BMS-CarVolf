import Link from "next/link";
import { ChevronRight, MapPin, Phone } from "lucide-react";
import type { Appointment, Garage } from "@/data/types";
import { timeFor, workOf } from "@/lib/appointment";
import { isOpenAt, openStatus, placeLine } from "@/lib/garage";
import { dayNumber, formatDate, formatTime, indiaNow, shortMonth, timeOf, weekday } from "@/lib/time";
import { Initials, StatusTag } from "./ui";

export function AppointmentCard({ a }: { a: Appointment }) {
  const at = timeFor(a);
  return (
    <Link href={`/appointments/${a.id}`} className="card block hover:border-ink">
      <div className="flex gap-3.5">
        <span aria-hidden className="num h-[60px] w-[54px] shrink-0 rounded-xl bg-ink pt-1.5 text-center text-[13px] font-medium leading-4 text-surface">
          <b className="block text-[23px] leading-7">{dayNumber(at)}</b>
          {shortMonth(at)}
        </span>
        <div className="min-w-0 flex-1">
          <h3>{workOf(a)}</h3>
          <p className="text-soft"><span className="sr-only">{formatDate(at)}, </span>{weekday(at.slice(0, 10))}, {formatTime(timeOf(at))}</p>
          <p className="text-soft">{placeLine(a.garage.name, a.garage.area)}</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
        <StatusTag status={a.status} />
        <span className="font-semibold">View Details</span>
      </div>
    </Link>
  );
}

export function GarageCard({ g }: { g: Garage }) {
  const now = indiaNow();
  return (
    <Link href={`/garages/${g.id}`} className="card flex items-center gap-3.5 hover:border-ink">
      <span className="self-start"><Initials name={g.name} /></span>
      <div className="min-w-0 flex-1">
        <h3>{g.name}</h3>
        <p className="text-soft">{placeLine(g.area, g.city, g.pincode)}</p>
        <p className={isOpenAt(g, now) ? "text-good" : "text-warn"}>{openStatus(g, now)}</p>
        <p className="text-soft">{g.offers}</p>
      </div>
      <ChevronRight aria-hidden className="shrink-0" size={20} />
    </Link>
  );
}

export function CallAndDirections({ phone, place }: { phone: string; place: string }) {
  return (
    <div className={`grid gap-2.5 ${phone ? "grid-cols-2" : ""}`}>
      {phone && <a href={`tel:${phone}`} className="btn btn-outline"><Phone aria-hidden size={18} />Call</a>}
      <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`} target="_blank" rel="noreferrer" className="btn btn-outline"><MapPin aria-hidden size={18} />Directions</a>
    </div>
  );
}
