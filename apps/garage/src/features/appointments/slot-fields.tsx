"use client";

import { AlertTriangle } from "lucide-react";
import { DatePickerInput, SelectInput } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import type { BookingCalendar } from "@bms-carvolf/core/features/appointments/queries";
import { closedReason, TIME_OPTIONS, timeLabel } from "@bms-carvolf/core/features/appointments/schemas";

/** Day and time, with a warning (not a refusal) when the branch is shut then. */
export function SlotFields({ date, time, onDate, onTime, calendar, errors }: {
  date: string;
  time: string;
  onDate: (v: string) => void;
  onTime: (v: string) => void;
  calendar: BookingCalendar;
  errors: { date?: string; time?: string };
}) {
  const closed = date ? closedReason(calendar.hours, calendar.holidays, date, time) : null;
  const year = new Date().getFullYear();
  // A customer may have asked for a time that isn't on the half hour.
  const options = !time || TIME_OPTIONS.some((o) => o.value === time) ? TIME_OPTIONS : [...TIME_OPTIONS, { value: time, label: timeLabel(time) }].sort((a, b) => a.value.localeCompare(b.value));
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Day" required error={errors.date}>
          {(p) => <DatePickerInput {...p} value={date} onChange={onDate} fromYear={year} toYear={year + 1} />}
        </FormField>
        <FormField label="Time" required error={errors.time}>
          {(p) => <SelectInput {...p} value={time} onChange={onTime} options={options} placeholder="Choose a time" />}
        </FormField>
      </div>
      {closed && (
        <p role="status" className="flex items-start gap-2 text-sm text-warning-text">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {closed} You can still book it.
        </p>
      )}
    </div>
  );
}
