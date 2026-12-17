"use client";

import { ComboboxInput } from "@/components/forms/fields";
import { CHARGE_PRESETS } from "@bms-carvolf/core/config/checklists";

/**
 * Description for a labour or other charge: Labour Charge, General Check-Up or Other Charge from
 * the list, or any text typed and added. Used by Add Labour (Job Card) and the charge lines of
 * estimates and invoices.
 */
export function ChargeDescription({
  value,
  onChange,
  onBlur,
  placeholder = "Labour Charge, General Check-Up or your own",
  ...a11y
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: true;
  required?: boolean;
  "aria-describedby"?: string;
}) {
  const presets: readonly string[] = CHARGE_PRESETS;
  // Keep a typed description in the list so it shows as the current choice.
  const options = [...presets, ...(value && !presets.includes(value) ? [value] : [])].map((l) => ({ value: l, label: l }));
  return (
    <ComboboxInput
      {...a11y}
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      onCreate={(text) => onChange(text.charAt(0).toUpperCase() + text.slice(1))}
      options={options}
      placeholder={placeholder}
      emptyText="Type a description and choose Add."
    />
  );
}
