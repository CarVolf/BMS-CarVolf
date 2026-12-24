"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { Controller, type Control, type FieldPath, type FieldValues } from "react-hook-form";
import { format, isValid, parseISO } from "date-fns";
import { CalendarDays, X } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { SymbolLabel } from "@bms-carvolf/ui/symbol-label";
import { Calendar } from "@bms-carvolf/ui/calendar";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput as ComboboxInputPrimitive,
  ComboboxItem,
  ComboboxList,
} from "@bms-carvolf/ui/combobox";
import { Popover, PopoverContent, PopoverTrigger } from "@bms-carvolf/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@bms-carvolf/ui/select";
import { CatalogPicker, type CatalogGroup } from "@/components/forms/catalog-picker";
import { cn } from "@bms-carvolf/ui/utils";

/**
 * Themed form controls (replace native <select> and <input type="date">).
 * Values are plain strings ("" = empty), so they drop into Zod schemas unchanged.
 * Pass the FormField render props ({ id, aria-* }) straight through for labels and errors.
 */

/** `symbol` is shown instead of the label in a SelectInput. `group` and `sub` switch a ComboboxInput to the grouped catalogue list (category headings, a detail line per item). */
export type Option = { value: string; label: string; symbol?: string; disabled?: boolean; group?: string; sub?: string };

const EMPTY_OPTION = "__empty__";
const CREATE_OPTION = "__create__";
const addLabel = (text: string) => `Add “${text}”`;

type A11y = { id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string; required?: boolean };

// ---------- Select: short static lists (type, status, gender, rate…) ----------

export function SelectInput({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled,
  className,
  onBlur,
  ...a11y
}: A11y & {
  value: string | undefined | null;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  onBlur?: () => void;
}) {
  // An explicit "" option ("Not specified", "No permissions") must show as selected, so it
  // travels under a sentinel inside the select and maps back to "" for the form.
  const hasEmpty = options.some((o) => o.value === "");
  const toInner = (v: string) => (v === "" ? EMPTY_OPTION : v);
  const selected = options.find((o) => o.value === (value ?? ""));
  return (
    <Select
      value={value ? value : hasEmpty ? EMPTY_OPTION : ""}
      onValueChange={(v) => {
        // Radix reports "" when the options change under the current value. Nobody chose that
        // (an empty option travels as EMPTY_OPTION), and passing it on would clear the field.
        if (v !== "") onChange(v === EMPTY_OPTION ? "" : v);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        id={a11y.id}
        aria-label={a11y["aria-label"]}
        aria-invalid={a11y["aria-invalid"]}
        aria-describedby={a11y["aria-describedby"]}
        onBlur={onBlur}
        className={cn("w-full", className)}
      >
        {/* The label is rendered here, not by Radix's SelectValue, so server and client HTML match. */}
        <span data-slot="select-value" className={cn("truncate", !selected && "text-muted-foreground")}>
          {selected?.symbol ? <SymbolLabel symbol={selected.symbol} label={selected.label} /> : (selected?.label ?? placeholder)}
        </span>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value || EMPTY_OPTION} value={toInner(o.value)} textValue={o.label} disabled={o.disabled}>
            {o.symbol ? <SymbolLabel symbol={o.symbol} label={o.label} /> : o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---------- Combobox: long or searchable lists (states, cities, makes, customers…) ----------

export function ComboboxInput({
  value,
  onChange,
  options,
  placeholder = "Search…",
  emptyText = "No matches.",
  disabled,
  className,
  onBlur,
  onCreate,
  createLabel = addLabel,
  autoOpen,
  searchFirst,
  footer,
  ...a11y
}: A11y & {
  value: string | undefined | null;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  onBlur?: () => void;
  /** Lets the user keep what they typed when it isn't in the list: the last option becomes "Add “…”". */
  onCreate?: (text: string) => void;
  createLabel?: (text: string) => string;
  /** Grouped lists only (they use CatalogPicker): open with the cursor in the search box on mount. */
  autoOpen?: boolean;
  /** Grouped lists only: list nothing until something is typed, for long lists like parts. */
  searchFirst?: boolean;
  /** Grouped lists only: shown under the list, e.g. the part pickers' Show All Parts switch. */
  footer?: ReactNode | ((query: string) => ReactNode);
}) {
  const grouped = options.some((o) => o.group || o.sub);
  const groups = useMemo(() => {
    const map = new Map<string, CatalogGroup>();
    for (const o of options) {
      const k = o.group ?? "";
      if (!map.has(k)) map.set(k, { label: k, items: [] });
      map.get(k)!.items.push({ value: o.value, label: o.label, sub: o.sub, disabled: o.disabled });
    }
    return [...map.values()];
  }, [options]);
  const [query, setQuery] = useState("");
  const text = query.trim();
  const canCreate = Boolean(onCreate) && text.length > 0 && !options.some((o) => o.label.toLowerCase() === text.toLowerCase());
  const items = useMemo(() => {
    const all = canCreate ? [...options, { value: CREATE_OPTION, label: createLabel(text) }] : options;
    return ComboboxPrimitive.createItems(all, { getValue: (o) => o.value, getLabel: (o) => o.label });
  }, [options, canCreate, text, createLabel]);
  if (grouped) {
    return (
      <CatalogPicker
        id={a11y.id}
        aria-describedby={a11y["aria-describedby"]}
        aria-label={a11y["aria-label"]}
        aria-invalid={a11y["aria-invalid"]}
        value={value ?? ""}
        display={options.find((o) => o.value === value)?.label}
        groups={groups}
        onChange={onChange}
        onCreate={onCreate}
        onBlur={onBlur}
        placeholder={placeholder}
        searchPlaceholder={placeholder}
        emptyText={emptyText}
        className={className}
        autoOpen={autoOpen}
        searchFirst={searchFirst}
        footer={footer}
      />
    );
  }
  return (
    <Combobox
      // Typing highlights the first match, so Enter picks it.
      autoHighlight
      items={items}
      value={value ? value : null}
      onValueChange={(v) => {
        if (v === CREATE_OPTION) {
          onCreate?.(text);
          return;
        }
        onChange(v == null ? "" : String(v));
      }}
      onInputValueChange={(v) => setQuery(v)}
      disabled={disabled}
    >
      <ComboboxInputPrimitive
        id={a11y.id}
        aria-label={a11y["aria-label"]}
        aria-invalid={a11y["aria-invalid"]}
        aria-describedby={a11y["aria-describedby"]}
        onBlur={onBlur}
        placeholder={placeholder}
        showClear={Boolean(value)}
        className={cn("w-full", className)}
      />
      <ComboboxContent className="rounded-lg p-1 shadow-md">
        <ComboboxEmpty className="px-3 py-2 text-sm text-muted-foreground">{emptyText}</ComboboxEmpty>
        <ComboboxList className="max-h-72">
          {(o: Option) => (
            <ComboboxItem key={o.value} value={o.value} disabled={o.disabled} className="text-sm">
              {o.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

// ---------- Date picker: stores "YYYY-MM-DD" ----------

const toDate = (v: string | undefined | null) => {
  if (!v) return undefined;
  const d = parseISO(v);
  return isValid(d) ? d : undefined;
};

export function DatePickerInput({
  value,
  onChange,
  placeholder = "Pick a date",
  disabled,
  fromYear = 1950,
  toYear,
  className,
  onBlur,
  ...a11y
}: A11y & {
  value: string | undefined | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  fromYear?: number;
  toYear?: number;
  className?: string;
  onBlur?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = toDate(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="relative">
        <PopoverTrigger
          id={a11y.id}
          aria-label={a11y["aria-label"]}
          aria-invalid={a11y["aria-invalid"]}
          aria-describedby={a11y["aria-describedby"]}
          disabled={disabled}
          onBlur={onBlur}
          className={cn(
            "flex h-10 w-full items-center gap-2 rounded-lg border border-input bg-card px-3.5 text-left text-sm text-foreground outline-none hover:bg-accent focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-40 aria-invalid:border-destructive data-[popup-open]:border-ring data-[popup-open]:bg-card",
            className,
          )}
        >
          <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className={cn("flex-1 truncate", !selected && "text-muted-foreground")}>
            {selected ? format(selected, "d MMM yyyy") : placeholder}
          </span>
        </PopoverTrigger>
        {selected && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Clear date"
            className="absolute top-1/2 right-1 -translate-y-1/2"
            onClick={() => onChange("")}
          >
            <X />
          </Button>
        )}
      </div>
      <PopoverContent align="start" className="w-auto rounded-lg p-2 shadow-md">
        <CalendarPanel
          selected={selected}
          fromYear={fromYear}
          toYear={toYear}
          onSelect={(d) => {
            onChange(d ? format(d, "yyyy-MM-dd") : "");
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Mounted only while the popup is open, so "today" is read in the browser, never during prerender. */
function CalendarPanel({
  selected,
  fromYear,
  toYear,
  onSelect,
}: {
  selected: Date | undefined;
  fromYear: number;
  toYear?: number;
  onSelect: (d: Date | undefined) => void;
}) {
  const end = toYear ?? new Date().getFullYear() + 10;
  return (
    <Calendar
      className="[--cell-size:2.25rem]"
      mode="single"
      selected={selected}
      defaultMonth={selected}
      captionLayout="dropdown"
      startMonth={new Date(fromYear, 0)}
      endMonth={new Date(end, 11)}
      onSelect={onSelect}
    />
  );
}

// ---------- React Hook Form bindings ----------

type Bound<T extends FieldValues> = { control: Control<T>; name: FieldPath<T> };

export function FormSelect<T extends FieldValues>({ control, name, ...props }: Bound<T> & Omit<React.ComponentProps<typeof SelectInput>, "value" | "onChange">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => <SelectInput {...props} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} />}
    />
  );
}

export function FormCombobox<T extends FieldValues>({ control, name, ...props }: Bound<T> & Omit<React.ComponentProps<typeof ComboboxInput>, "value" | "onChange">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => <ComboboxInput {...props} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} />}
    />
  );
}

export function FormDatePicker<T extends FieldValues>({ control, name, ...props }: Bound<T> & Omit<React.ComponentProps<typeof DatePickerInput>, "value" | "onChange">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => <DatePickerInput {...props} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} />}
    />
  );
}
