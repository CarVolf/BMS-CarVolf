import { DAYS, type BusinessHours, type Day, type Garage, type GarageService, type Holiday } from "@/data/types";
import { formatPrice } from "./format";
import { addDays, dayOf, formatTime, timeOf, weekday } from "./time";

/**
 * "₹3,499 + GST", "From ₹3,499 + GST", or null for no price. The only place that decides it: each garage chooses whether customers
 * see prices. A price of 0 means the garage never filled it in, not that the work is free.
 */
export function priceLabel(g: Pick<Garage, "showPrices">, s: GarageService): string | null {
  if (!g.showPrices || !s.pricePaise) return null;
  return `${s.priceFrom ? "From " : ""}${formatPrice(s.pricePaise)}${s.priceIncludesTax === false ? " + GST" : ""}`;
}

/** "Malviya Nagar, Jaipur": only the parts the garage filled in. */
export const placeLine = (...parts: string[]) => parts.filter(Boolean).join(", ");

export type Calendar = { hours: BusinessHours; holidays: readonly Holiday[] };
const hoursOn = (c: Calendar, day: string) => c.hours[weekday(day).slice(0, 3).toLowerCase() as Day];

export const isOpenOn = (c: Calendar, day: string) => hoursOn(c, day).open && !c.holidays.some((h) => h.day === day);
export function isOpenAt(c: Calendar, at: string): boolean {
  const h = hoursOn(c, dayOf(at));
  return isOpenOn(c, dayOf(at)) && timeOf(at) >= h.from && timeOf(at) < h.to;
}

/** "Open until 7:30 pm", "Closed, opens 9:30 am" (today or tomorrow) or "Closed, opens Mon 9:30 am". */
export function openStatus(c: Calendar, now: string): string {
  const today = dayOf(now);
  if (isOpenAt(c, now)) return `Open until ${formatTime(hoursOn(c, today).to)}`;
  for (let i = timeOf(now) < hoursOn(c, today).from ? 0 : 1; i <= 7; i++) {
    const day = addDays(today, i);
    if (isOpenOn(c, day)) return `Closed, opens ${i > 1 ? `${weekday(day).slice(0, 3)} ` : ""}${formatTime(hoursOn(c, day).from)}`;
  }
  return "Closed";
}

const NAMES: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

/** One line for each run of days with the same hours: "Monday to Saturday, 9:30 am to 7:30 pm", "Sunday, closed". */
export function hoursLines(hours: BusinessHours): string[] {
  const text = (d: Day) => (hours[d].open ? `${formatTime(hours[d].from)} to ${formatTime(hours[d].to)}` : "closed");
  const runs: { from: Day; to: Day; text: string }[] = [];
  for (const d of DAYS) {
    const last = runs[runs.length - 1];
    if (last?.text === text(d)) last.to = d;
    else runs.push({ from: d, to: d, text: text(d) });
  }
  if (runs.length === 1) return [`Every day, ${runs[0].text}`];
  return runs.map((r) => `${r.from === r.to ? NAMES[r.from] : `${NAMES[r.from]} to ${NAMES[r.to]}`}, ${r.text}`);
}

const CHOICES = ["10:00", "12:00", "15:00"];
/** The next ten days, starting tomorrow. */
export const bookingDays = (today: string) => Array.from({ length: 10 }, (_, i) => addDays(today, i + 1));
/** The preferred times on offer that day: those at which the garage is open. */
export function bookingTimes(c: Calendar, day: string): string[] {
  if (!isOpenOn(c, day)) return [];
  const h = hoursOn(c, day);
  const times = CHOICES.filter((t) => t >= h.from && t < h.to);
  return times.length ? times : [h.from];
}
export const isBookable = (c: Calendar, at: string, now: string) => at > now && isOpenAt(c, at);
