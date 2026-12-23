"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { PackagePlus, Plus, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { FormField } from "@/components/forms/form-field";
import { ComboboxInput, FormCombobox } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { BatchFields } from "@/features/inventory/batches/batch-fields";
import { recordPartIn } from "@bms-carvolf/core/features/inventory/part-in/actions";
import { recordPartInSchema, type RecordPartInInput } from "@bms-carvolf/core/features/inventory/part-in/schemas";

export type PartInOptions = {
  /** fits: the cars the part fits, "" when none are recorded. */
  parts: { id: string; name: string; partNumber: string; fits: string; category: string | null; unit: string; purchasePrice: number | null; keepsBatches: boolean }[];
  suppliers: { id: string; name: string }[];
};

const EMPTY_LINE = { partId: "", quantity: "1", unitCost: "", batchNo: "", expiresOn: "" };

/** "Record Part In" on Inventory → Part In: parts received without a purchase order. */
export function RecordPartInButton({ options, branchName }: { options: PartInOptions; branchName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <PackagePlus />
        Record Part In
      </Button>
      <Presence open={open}>{(o) => <RecordPartInSheet open={o} onOpenChange={setOpen} options={options} branchName={branchName} />}</Presence>
    </>
  );
}

function RecordPartInSheet({ open, onOpenChange, options, branchName }: { open: boolean; onOpenChange: (open: boolean) => void; options: PartInOptions; branchName: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { register, control, handleSubmit, formState, setError, setValue, getValues } = useForm<RecordPartInInput>({
    resolver: zodResolver(recordPartInSchema, undefined, { raw: true }) as never,
    defaultValues: { supplierId: "", billNo: "", note: "", lines: [EMPTY_LINE] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" });
  const e = formState.errors;
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange(onOpenChange);

  const partOptions = useMemo(() => options.parts.map((p) => ({ value: p.id, label: p.name, group: p.category || "Other Parts", sub: [p.partNumber, p.fits].filter(Boolean).join(" · ") })), [options.parts]);
  const supplierOptions = useMemo(() => options.suppliers.map((s) => ({ value: s.id, label: s.name })), [options.suppliers]);
  const byId = useMemo(() => new Map(options.parts.map((p) => [p.id, p])), [options.parts]);

  function save(values: RecordPartInInput) {
    startTransition(async () => {
      const r = await recordPartIn(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:720px]">
        <SheetHeader>
          <SheetTitle>Record Part In</SheetTitle>
          <SheetDescription>Parts received at {branchName} without a purchase order. Stock goes up when you save.</SheetDescription>
        </SheetHeader>
        <form id="record-part-in" method="post" noValidate onSubmit={handleSubmit(save)} className="flex flex-col gap-5 px-5 pb-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Supplier" error={e.supplierId?.message} help="Optional. Add new ones under Suppliers.">
              {(p) => <FormCombobox {...p} control={control} name="supplierId" options={supplierOptions} placeholder="Search suppliers" emptyText="No supplier by that name." />}
            </FormField>
            <FormField label="Bill No." error={e.billNo?.message}>
              {(p) => <Input {...p} {...register("billNo")} maxLength={40} placeholder="e.g. 1042" />}
            </FormField>
          </div>

          <div className="flex flex-col gap-3">
            <span className="text-sm font-medium text-foreground">Parts</span>
            {fields.map((f, i) => {
              const le = e.lines?.[i];
              // Column labels show on the first row; later rows keep them for screen readers only.
              const rowLabel = i === 0 ? undefined : "[&_label]:sr-only";
              return (
                <div key={f.id} className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_96px_120px_36px]">
                  <FormField label="Part" className={rowLabel} error={le?.partId?.message}>
                    {(p) => (
                      <Controller
                        control={control}
                        name={`lines.${i}.partId`}
                        render={({ field }) => (
                          <ComboboxInput
                            {...p}
                            value={field.value}
                            onBlur={field.onBlur}
                            onChange={(id) => {
                              field.onChange(id);
                              // Prefill the part's purchase price when the cost is still empty.
                              const price = byId.get(id)?.purchasePrice;
                              if (price != null && !getValues(`lines.${i}.unitCost`)) setValue(`lines.${i}.unitCost`, String(price / 100), { shouldDirty: true });
                            }}
                            options={partOptions}
                            placeholder="Search by name or part number"
                          />
                        )}
                      />
                    )}
                  </FormField>
                  <FormField label="Quantity" className={rowLabel} error={le?.quantity?.message}>
                    {(p) => <Input {...p} {...register(`lines.${i}.quantity`)} inputMode="decimal" placeholder="1" />}
                  </FormField>
                  <FormField label="Unit Cost (₹)" className={rowLabel} error={le?.unitCost?.message}>
                    {(p) => <Input {...p} {...register(`lines.${i}.unitCost`)} inputMode="decimal" placeholder="0.00" />}
                  </FormField>
                  <Button type="button" variant="ghost" size="icon" className={i === 0 ? "sm:mt-7" : undefined} aria-label={`Remove part ${i + 1}`} disabled={fields.length === 1} onClick={() => remove(i)}>
                    <Trash2 />
                  </Button>
                  {byId.get(lines?.[i]?.partId ?? "")?.keepsBatches && (
                    <BatchFields
                      name={byId.get(lines[i]!.partId)!.name}
                      value={lines[i]!}
                      onChange={(v) => {
                        setValue(`lines.${i}.batchNo`, v.batchNo ?? "", { shouldDirty: true });
                        setValue(`lines.${i}.expiresOn`, v.expiresOn ?? "", { shouldDirty: true });
                      }}
                      errors={le}
                      className="sm:col-span-3"
                    />
                  )}
                </div>
              );
            })}
            {e.lines?.message && <span className="text-xs text-destructive">{e.lines.message}</span>}
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => append(EMPTY_LINE)} disabled={fields.length >= 50}>
                <Plus />
                Add Part
              </Button>
            </div>
          </div>

          <FormField label="Note" error={e.note?.message}>
            {(p) => <Input {...p} {...register("note")} maxLength={200} placeholder="Optional" />}
          </FormField>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form="record-part-in" disabled={pending}>
            {pending ? "Saving…" : "Add to Stock"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
