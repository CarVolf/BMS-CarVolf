import type { Appointment, AppointmentStatus } from "@/data/types";
import { formatDayTime } from "./time";

/** A booking starts as a request; only the garage confirms it. */
const NEXT: Record<AppointmentStatus, AppointmentStatus[]> = {
  requested: ["confirmed", "declined", "cancelled"],
  confirmed: ["checked_in", "cancelled", "no_show"],
  declined: [],
  cancelled: [],
  checked_in: [],
  no_show: [],
};

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  requested: "Requested",
  confirmed: "Confirmed",
  declined: "Declined",
  cancelled: "Cancelled",
  checked_in: "Checked In",
  no_show: "No Show",
};

export const canBecome = (from: AppointmentStatus, to: AppointmentStatus) => NEXT[from].includes(to);
/** Still ahead: the garage or the customer has something left to do. */
export const isActive = (s: AppointmentStatus) => NEXT[s].length > 0;
/** The confirmed time once there is one, else the requested time. */
export const timeFor = (a: Appointment) => a.confirmedFor ?? a.requestedFor;
export const workOf = (a: Appointment) => (a.services.length ? a.services.join(", ") : "Problem described");

/** Soonest first. */
export const upcoming = (list: Appointment[]) => list.filter((a) => isActive(a.status)).sort((a, b) => timeFor(a).localeCompare(timeFor(b)));
/** Latest first. */
export const past = (list: Appointment[]) => list.filter((a) => !isActive(a.status)).sort((a, b) => timeFor(b).localeCompare(timeFor(a)));

export type Step = { title: string; detail?: string; state: "done" | "current" | "next" | "stopped" };

export function timeline(a: Appointment): Step[] {
  const sent: Step = { title: "Request sent", detail: formatDayTime(a.requestedAt), state: "done" };
  const confirmed: Step[] = a.confirmedAt ? [{ title: "Garage confirmed", detail: formatDayTime(a.confirmedAt), state: "done" }] : [];
  const closed = (title: string, state: Step["state"], reason?: string): Step => ({
    title,
    state,
    detail: [a.closedAt && formatDayTime(a.closedAt), reason].filter(Boolean).join(". ") || undefined,
  });
  const arrive: Step = { title: "Checked in at the garage", state: "next" };
  switch (a.status) {
    case "requested":
      return [sent, { title: "Waiting for the garage", detail: "It will confirm the time", state: "current" }, { title: "Bring your car in", state: "next" }, arrive];
    case "confirmed":
      return [sent, ...confirmed, { title: "Bring your car in", detail: formatDayTime(timeFor(a)), state: "current" }, arrive];
    case "checked_in":
      return [sent, ...confirmed, closed("Checked in at the garage", "done")];
    case "declined":
      return [sent, closed("Garage declined", "stopped", a.declineReason)];
    case "cancelled":
      return [sent, ...confirmed, closed(a.cancelledBy === "garage" ? "The garage cancelled" : "You cancelled", "stopped", a.cancelReason)];
    case "no_show":
      return [sent, ...confirmed, closed("Car not brought in", "stopped")];
  }
}
