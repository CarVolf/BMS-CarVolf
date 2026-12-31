"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@bms-carvolf/ui/sheet";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { createAppointment } from "@bms-carvolf/core/features/appointments/actions";
import type { BookingCalendar } from "@bms-carvolf/core/features/appointments/queries";
import { appointmentSchema, type AppointmentInput } from "@bms-carvolf/core/features/appointments/schemas";
import { SlotFields } from "./slot-fields";

/** "New Appointment" in the page header: a booking taken by phone or at the counter. */
export function NewAppointmentButton({ calendar, branchName }: { calendar: BookingCalendar; branchName: string }) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const unsaved = useUnsavedChanges(open && dirty);
  const close = unsaved.guardOpenChange(setOpen);
  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetTrigger asChild>
        <Button>
          <Plus />
          New Appointment
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:560px]">
        <SheetHeader>
          <SheetTitle>New Appointment</SheetTitle>
          <SheetDescription>Books a visit at {branchName}, confirmed straight away. The caller doesn&apos;t have to be a customer yet.</SheetDescription>
        </SheetHeader>
        <Presence open={open}>{() => <AppointmentForm calendar={calendar} onDirtyChange={setDirty} onCancel={() => close(false)} onDone={() => setOpen(false)} />}</Presence>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}

function AppointmentForm({ calendar, onDirtyChange, onCancel, onDone }: { calendar: BookingCalendar; onDirtyChange: (dirty: boolean) => void; onCancel: () => void; onDone: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { register, handleSubmit, control, setValue, setError, formState } = useForm<AppointmentInput>({
    resolver: zodResolver(appointmentSchema, undefined, { raw: true }) as never,
    defaultValues: { name: "", phone: "", registrationNo: "", vehicleName: "", work: "", notes: "", date: "", time: "" },
  });
  const errors = formState.errors;
  const [date, time] = useWatch({ control, name: ["date", "time"] });
  const unsavedEdits = formState.isDirty && !pending;
  useEffect(() => {
    onDirtyChange(unsavedEdits);
    return () => onDirtyChange(false);
  }, [unsavedEdits, onDirtyChange]);
  const setSlot = (field: "date" | "time") => (v: string) => setValue(field, v, { shouldDirty: true, shouldValidate: formState.isSubmitted });

  function submit(values: AppointmentInput) {
    startTransition(async () => {
      const r = await createAppointment(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof AppointmentInput, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onDone();
      router.replace(`/appointments?appointment=${r.data.id}`, { scroll: false });
    });
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-5 px-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Customer Name" required error={errors.name?.message}>
          {(p) => <Input {...p} {...register("name")} autoComplete="off" placeholder="Anita Verma" />}
        </FormField>
        <FormField label="Mobile Number" required error={errors.phone?.message}>
          {(p) => <Input {...p} {...register("phone")} inputMode="tel" autoComplete="off" placeholder="98290 12345" />}
        </FormField>
        <FormField label="Registration Number" error={errors.registrationNo?.message} help="Finds the vehicle's record when it arrives.">
          {(p) => <Input {...p} {...register("registrationNo")} autoComplete="off" className="font-mono uppercase placeholder:normal-case" placeholder="MH 12 AB 3456" />}
        </FormField>
        <FormField label="Vehicle" error={errors.vehicleName?.message}>
          {(p) => <Input {...p} {...register("vehicleName")} autoComplete="off" placeholder="Maruti Swift VXi" />}
        </FormField>
      </div>
      <FormField label="Work Needed" required error={errors.work?.message}>
        {(p) => <Textarea {...p} {...register("work")} rows={3} maxLength={1000} placeholder="Periodic service; AC not cooling" />}
      </FormField>
      <SlotFields date={date} time={time} onDate={setSlot("date")} onTime={setSlot("time")} calendar={calendar} errors={{ date: errors.date?.message, time: errors.time?.message }} />
      <FormField label="Notes" error={errors.notes?.message} help="For your team only.">
        {(p) => <Textarea {...p} {...register("notes")} rows={2} maxLength={500} />}
      </FormField>
      <SheetFooter className="sticky bottom-0 -mx-4 flex-row justify-end gap-2 border-t border-border bg-card">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Booking…" : "Book Appointment"}
        </Button>
      </SheetFooter>
    </form>
  );
}
