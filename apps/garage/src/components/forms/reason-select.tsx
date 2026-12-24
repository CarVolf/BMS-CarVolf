"use client";

import { useState } from "react";
import { Controller, type Control, type FieldPath, type FieldValues } from "react-hook-form";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { SelectInput } from "@/components/forms/fields";

const OTHER = "Other";

type Props = Omit<React.ComponentProps<typeof SelectInput>, "options" | "value" | "onChange"> & { reasons: readonly string[]; maxLength?: number };

/**
 * Every "Reason" field: a list of set reasons (REASONS in core config/reasons.ts), with Other
 * opening a box for the person's own words. The value is the reason's text, "" until one is given.
 */
export function ReasonSelect({ value, onChange, reasons, maxLength = 300, onBlur, placeholder = "Choose a reason", ...rest }: Props & { value: string | undefined; onChange: (reason: string) => void }) {
  const [other, setOther] = useState(false);
  // A form reset clears the value, so the list goes back to unchosen unless Other is open.
  const picked = other ? OTHER : reasons.includes(value ?? "") ? value : "";
  return (
    <div className="flex flex-col gap-2">
      <SelectInput
        {...rest}
        value={picked}
        placeholder={placeholder}
        options={[...reasons, OTHER].map((r) => ({ value: r, label: r }))}
        onChange={(r) => {
          setOther(r === OTHER);
          onChange(r === OTHER ? "" : r);
        }}
      />
      {/* The Enter that picks Other also lands in the box it opens: drop that empty first line. */}
      {other && (
        <Textarea aria-label="Other reason" aria-invalid={rest["aria-invalid"]} aria-describedby={rest["aria-describedby"]} value={value ?? ""} onChange={(e) => onChange(e.target.value.replace(/^\n+/, ""))} onBlur={onBlur} maxLength={maxLength} rows={2} autoFocus placeholder="Type the reason" disabled={rest.disabled} />
      )}
    </div>
  );
}

export function FormReasonSelect<T extends FieldValues>({ control, name, ...props }: Props & { control: Control<T>; name: FieldPath<T> }) {
  return <Controller control={control} name={name} render={({ field }) => <ReasonSelect {...props} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} />} />;
}
