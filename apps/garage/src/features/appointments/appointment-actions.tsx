"use client";

import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { cancelAppointment, confirmAppointment, declineAppointment, markNoShow, rescheduleAppointment } from "@bms-carvolf/core/features/appointments/actions";
import type { BookingCalendar } from "@bms-carvolf/core/features/appointments/queries";
import { ConfirmDialog, ReasonDialog, SlotDialog } from "./dialogs";

type Props = {
  id: string;
  name: string;
  status: "requested" | "confirmed";
  scheduledFor: string;
  /** Its time has come, so not turning up can be recorded. */
  due: boolean;
  calendar: BookingCalendar;
  /** Where the visit is opened; null without the right to. */
  arrive: { href: string; label: string } | null;
  /** The appointment's branch when it isn't the active one. */
  otherBranch: string | null;
};

/** What staff can do with a request or a confirmed appointment. */
export function AppointmentActions({ id, name, status, scheduledFor, due, calendar, arrive, otherBranch }: Props) {
  if (status === "requested") {
    return (
      <div className="flex flex-wrap gap-2">
        <SlotDialog
          trigger={{ label: "Confirm", variant: "default", icon: <Check /> }}
          title={`Confirm ${name}'s appointment?`}
          description="Keep the time they asked for, or call them first and agree another."
          submit="Confirm Appointment"
          busy="Confirming…"
          scheduledFor={scheduledFor}
          calendar={calendar}
          action={(slot) => confirmAppointment(id, slot)}
        />
        <ReasonDialog trigger={{ label: "Decline" }} title={`Decline ${name}'s request?`} description="They see that it was declined, with this reason." submit="Decline Request" busy="Declining…" reasons={REASONS.declineAppointment} action={(v) => declineAppointment(id, v)} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {otherBranch ? (
        <p className="text-sm text-muted-foreground">Booked at {otherBranch}. Switch to that branch to open the visit.</p>
      ) : (
        arrive && (
          <div>
            <Button asChild><Link href={arrive.href}>{arrive.label}
              <ArrowRight /></Link></Button>
          </div>
        )
      )}
      <div className="flex flex-wrap gap-2">
        <SlotDialog trigger={{ label: "Change Time" }} title={`Move ${name}'s appointment?`} description="Agree the new time with the customer first." submit="Save Time" busy="Saving…" scheduledFor={scheduledFor} calendar={calendar} action={(slot) => rescheduleAppointment(id, slot)} />
        {due && <ConfirmDialog trigger={{ label: "Mark No-Show" }} title={`Mark ${name} as a no-show?`} description="The vehicle didn't come in. The appointment closes and moves to Past." submit="Mark No-Show" busy="Saving…" action={() => markNoShow(id)} />}
        <ReasonDialog trigger={{ label: "Cancel Appointment" }} title={`Cancel ${name}'s appointment?`} description="The appointment closes and moves to Past." submit="Cancel Appointment" busy="Cancelling…" reasons={REASONS.cancelAppointment} action={(v) => cancelAppointment(id, v)} />
      </div>
    </div>
  );
}
