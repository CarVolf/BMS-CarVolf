import type { Garage, GarageService, WeeklyHours } from "@/data/types";
import { addDays, dayOf, formatTime, timeOf, weekday, WEEKDAYS } from "./time";

/** The price to show, or null. The only place that decides it: each garage chooses whether customers see prices. */
export const visiblePrice = (g: Garage, s: GarageService) => (g.showPrices ? s.pricePaise : null);

export const isOpenOn = (h: WeeklyHours, day: string) => !h.closedOn.includes(weekday(day));
export const isOpenAt = (h: WeeklyHours, at: string) => isOpenOn(h, dayOf(at)) && timeOf(at) >= h.opens && timeOf(at) < h.closes;

/** "Open until 7:30 pm", "Closed, opens 9:30 am" (today or tomorrow) or "Closed, opens Mon 9:30 am". */
export function openStatus(h: WeeklyHours, now: string): string {
  if (isOpenAt(h, now)) return `Open until ${formatTime(h.closes)}`;
  const today = dayOf(now);
  const from = timeOf(now) < h.opens ? 0 : 1;
  for (let i = from; i <= 7; i++) {
    const day = addDays(today, i);
    if (isOpenOn(h, day)) return `Closed, opens ${i > 1 ? `${weekday(day).slice(0, 3)} ` : ""}${formatTime(h.opens)}`;
  }
  return "Closed";
}

/** "Monday to Saturday, 9:30 am to 7:30 pm". */
export function hoursSummary(h: WeeklyHours): string {
  const week = [...WEEKDAYS.slice(1), WEEKDAYS[0]];
  const open = week.filter((d) => !h.closedOn.includes(d));
  if (!open.length) return "Closed";
  const run = week.indexOf(open[open.length - 1]) - week.indexOf(open[0]) === open.length - 1;
  const days =
    open.length === 7 ? "Every day"
    : run && open.length > 1 ? `${open[0]} to ${open[open.length - 1]}`
    : h.closedOn.length === 1 ? `Every day except ${h.closedOn[0]}`
    : open.map((d) => d.slice(0, 3)).join(", ");
  return `${days}, ${formatTime(h.opens)} to ${formatTime(h.closes)}`;
}

const CHOICES = ["10:00", "12:00", "15:00"];
/** The next ten days, starting tomorrow. */
export const bookingDays = (today: string) => Array.from({ length: 10 }, (_, i) => addDays(today, i + 1));
/** The preferred times on offer: those at which the garage is open. */
export function bookingTimes(h: WeeklyHours): string[] {
  const times = CHOICES.filter((t) => t >= h.opens && t < h.closes);
  return times.length ? times : [h.opens];
}
export const isBookable = (h: WeeklyHours, at: string, now: string) => at > now && isOpenAt(h, at);
