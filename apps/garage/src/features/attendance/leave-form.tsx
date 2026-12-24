"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { CalendarPlus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Presence } from "@bms-carvolf/ui/presence";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { FormField } from "@/components/forms/form-field";
import { FormReasonSelect } from "@/components/forms/reason-select";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { ComboboxInput, DatePickerInput, SelectInput } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { applyLeave } from "@bms-carvolf/core/features/attendance/actions";
import { leaveSchema, type LeaveInput } from "@bms-carvolf/core/features/attendance/schemas";
import { LEAVE_TYPE_LABELS, LEAVE_TYPES } from "@bms-carvolf/core/features/attendance/settings";

const TYPE_OPTIONS = LEAVE_TYPES.map((t) => ({ value: t, label: LEAVE_TYPE_LABELS[t] }));

type Props = {
  /** Staff to apply for (managers). Without it, the request is the signed-in person's own. */
  staff?: { value: string; label: string }[];
  today: string;
  variant?: "default" | "outline";
};

/** "Apply Leave" and its sheet. */
export function ApplyLeaveButton({ staff, today, variant = "default" }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <CalendarPlus />
        Apply Leave
      </Button>
      <Presence open={open}>{(o) => <LeaveSheet open={o} onOpenChange={setOpen} staff={staff} today={today} />}</Presence>
    </>
  );
}

function LeaveSheet({ open, onOpenChange, staff, today }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<LeaveInput>({
    resolver: zodResolver(leaveSchema, undefined, { raw: true }) as never,
    defaultValues: { staffId: "", type: "casual", fromDay: today, toDay: today, halfDay: false, reason: "" },
  });
  const { control, handleSubmit, setError, setValue, formState } = form;
  const errors = formState.errors;
  const fromDay = useWatch({ control, name: "fromDay" });
  const halfDay = useWatch({ control, name: "halfDay" });
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange(onOpenChange);

  function submit(values: LeaveInput) {
    if (staff && !values.staffId) {
      setError("staffId", { message: "Choose a staff member." });
      return;
    }
    startTransition(async () => {
      const r = await applyLeave(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof LeaveInput, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:480px]">
        <SheetHeader>
          <SheetTitle>Apply Leave</SheetTitle>
          <SheetDescription>Week offs and holidays inside the dates aren&apos;t counted.</SheetDescription>
        </SheetHeader>
        <form id="leave-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-5 px-6 pb-6" noValidate>
          {staff && (
            <FormField label="Staff" required error={errors.staffId?.message}>
              {(p) => <Controller control={control} name="staffId" render={({ field }) => <ComboboxInput {...p} value={field.value} onChange={field.onChange} options={staff} />} />}
            </FormField>
          )}
          <FormField label="Leave Type" required error={errors.type?.message}>
            {(p) => <Controller control={control} name="type" render={({ field }) => <SelectInput {...p} value={field.value} onChange={field.onChange} options={TYPE_OPTIONS} />} />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="From" required error={errors.fromDay?.message}>
              {(p) => (
                <Controller
                  control={control}
                  name="fromDay"
                  render={({ field }) => (
                    <DatePickerInput
                      {...p}
                      value={field.value}
                      fromYear={Number(today.slice(0, 4)) - 1}
                      toYear={Number(today.slice(0, 4)) + 1}
                      onChange={(v) => {
                        field.onChange(v);
                        if (halfDay) setValue("toDay", v, { shouldDirty: true });
                      }}
                    />
                  )}
                />
              )}
            </FormField>
            <FormField label="To" required error={errors.toDay?.message}>
              {(p) => (
                <Controller
                  control={control}
                  name="toDay"
                  render={({ field }) => (
                    <DatePickerInput {...p} value={field.value} onChange={field.onChange} disabled={Boolean(halfDay)} fromYear={Number(today.slice(0, 4)) - 1} toYear={Number(today.slice(0, 4)) + 1} />
                  )}
                />
              )}
            </FormField>
          </div>
          <Controller
            control={control}
            name="halfDay"
            render={({ field }) => (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label="Half Day"
                  checked={Boolean(field.value)}
                  onCheckedChange={(on) => {
                    field.onChange(Boolean(on));
                    if (on) setValue("toDay", fromDay, { shouldDirty: true });
                  }}
                />
                Half Day
                {errors.halfDay?.message && <span className="text-xs text-destructive">{errors.halfDay.message}</span>}
              </label>
            )}
          />
          <FormField label="Reason" required error={errors.reason?.message}>
            {(p) => <FormReasonSelect {...p} control={control} name="reason" reasons={REASONS.leave} />}
          </FormField>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="leave-form" disabled={pending}>
            {pending ? "Sending…" : "Submit Request"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
