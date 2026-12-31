import { z } from "zod";
import { indianMobile, isValidRegistration, optionalText, requiredText } from "../../lib/validation";
import { DAY_LABELS, DAYS, type BusinessHours } from "../settings/settings-schemas";

/** Client-safe rules, tabs and forms for Appointments and customer registrations. */

export type AppointmentStatus = "requested" | "confirmed" | "declined" | "cancelled" | "checked_in" | "no_show";

/** Only the garage confirms; nothing changes once it is closed. */
const NEXT: Record<AppointmentStatus, AppointmentStatus[]> = {
  requested: ["confirmed", "declined", "cancelled"],
  confirmed: ["checked_in", "cancelled", "no_show"],
  declined: [],
  cancelled: [],
  checked_in: [],
  no_show: [],
};
export const canBecome = (from: AppointmentStatus, to: AppointmentStatus) => NEXT[from].includes(to);

export const APPOINTMENT_TABS = [
  { key: "upcoming", label: "Upcoming" },
  { key: "requests", label: "Requests" },
  { key: "past", label: "Past" },
] as const;
export type AppointmentTab = (typeof APPOINTMENT_TABS)[number]["key"];

export const REGISTRATION_TABS = [
  { key: "new", label: "New" },
  { key: "accepted", label: "Accepted" },
] as const;
export type RegistrationTab = (typeof REGISTRATION_TABS)[number]["key"];

/** Primary tabs of the section. */
export const APPOINTMENT_PAGES = [
  { href: "/appointments", label: "Appointments" },
  { href: "/appointments/registrations", label: "Registrations" },
];

// ---------- Day and time (India time) ----------

/** "10:00 am" for "10:00". */
export function timeLabel(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** Every half hour from 7:00 am to 9:00 pm. */
export const TIME_OPTIONS = Array.from({ length: 29 }, (_, i) => {
  const value = `${String(7 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
  return { value, label: timeLabel(value) };
});

export const istInstant = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
/** The India date and time of an instant, as the form edits them. */
export function istParts(at: Date | string): { date: string; time: string } {
  const iso = new Date(new Date(at).getTime() + 330 * 60_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * Why the branch is shut at that day and time, or null. Staff are warned and may still book (an owner
 * can open for someone); the customer app must refuse.
 */
export function closedReason(hours: BusinessHours, holidays: readonly { day: string; name: string }[], date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const holiday = holidays.find((h) => h.day === date);
  if (holiday) return `Closed that day: ${holiday.name}.`;
  const day = DAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]!;
  const h = hours[day];
  if (!h.open) return `Closed on ${DAY_LABELS[day]}s.`;
  if (time && (time < h.from || time >= h.to)) return `Open ${timeLabel(h.from)} to ${timeLabel(h.to)} on ${DAY_LABELS[day]}s.`;
  return null;
}

// ---------- Forms ----------

const slot = {
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the day.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Choose the day."),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose the time."),
};
/** Past times are refused, and so is a year typed wrong. */
function checkSlot(v: { date: string; time: string }, ctx: z.RefinementCtx) {
  const at = istInstant(v.date, v.time).getTime();
  if (at <= Date.now()) ctx.addIssue({ code: "custom", path: ["time"], message: "This time has passed. Choose a later one." });
  else if (at > Date.now() + 366 * 864e5) ctx.addIssue({ code: "custom", path: ["date"], message: "Choose a day within a year." });
}

export const slotSchema = z.object(slot).superRefine(checkSlot);
export type SlotInput = z.input<typeof slotSchema>;

/** New Appointment: who called, about which vehicle and what for. A caller needn't be a customer yet. */
export const appointmentSchema = z
  .object({
    ...slot,
    name: requiredText("the customer's name", 120),
    phone: indianMobile,
    registrationNo: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v.toUpperCase() : undefined))
      .refine((v) => !v || isValidRegistration(v), "Enter a valid registration, such as MH 12 AB 3456."),
    vehicleName: optionalText(120),
    work: z.string().trim().min(1, "Enter what the vehicle needs.").max(1000, "Keep it under 1000 characters."),
    notes: optionalText(500),
  })
  .superRefine(checkSlot);
export type AppointmentInput = z.input<typeof appointmentSchema>;
export type AppointmentValues = z.output<typeof appointmentSchema>;

export const reasonSchema = z.object({ reason: z.string().trim().min(3, "Choose a reason.").max(300, "Keep the reason under 300 characters.") });
export type ReasonInput = z.input<typeof reasonSchema>;

/** What a booking is for, in one line per item. */
export const workLines = (a: { services: readonly string[]; problem: string | null }) => [...a.services, ...(a.problem ? [a.problem] : [])];
