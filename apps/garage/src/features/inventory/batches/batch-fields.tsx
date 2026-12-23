"use client";

import { DatePickerInput } from "@/components/forms/fields";
import { Input } from "@bms-carvolf/ui/input";
import { cn } from "@bms-carvolf/ui/utils";

type Value = { batchNo?: string; expiresOn?: string };

/** Batch number and expiry for goods arriving, under their line. Shown only for parts that keep batches. */
export function BatchFields({ name, value, onChange, errors, className }: { name: string; value: Value; onChange: (v: Value) => void; errors?: { batchNo?: { message?: string }; expiresOn?: { message?: string } }; className?: string }) {
  const problem = errors?.batchNo?.message ?? errors?.expiresOn?.message;
  return (
    <div className={cn("grid grid-cols-2 gap-3", className)}>
      <div className="flex flex-col gap-1">
        <span aria-hidden className="text-xs text-muted-foreground">Batch No.</span>
        <Input aria-label={`Batch number, ${name}`} aria-invalid={errors?.batchNo ? true : undefined} value={value.batchNo ?? ""} onChange={(e) => onChange({ ...value, batchNo: e.target.value })} maxLength={40} autoComplete="off" autoCapitalize="characters" placeholder="As printed" />
      </div>
      <div className="flex flex-col gap-1">
        <span aria-hidden className="text-xs text-muted-foreground">Expiry Date</span>
        <DatePickerInput aria-label={`Expiry date, ${name}`} aria-invalid={errors?.expiresOn ? true : undefined} value={value.expiresOn} onChange={(expiresOn) => onChange({ ...value, expiresOn })} fromYear={new Date().getFullYear() - 5} toYear={new Date().getFullYear() + 15} />
      </div>
      {problem && <p className="col-span-2 text-sm text-destructive">{problem}</p>}
    </div>
  );
}
