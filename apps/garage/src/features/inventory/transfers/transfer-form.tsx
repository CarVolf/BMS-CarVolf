"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { ComboboxInput, FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { saveTransferAction } from "@bms-carvolf/core/features/inventory/transfers/actions";
import type { TransferFormOptions } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { GSTIN_MESSAGE, sameGstin, transferSchema, type TransferInput } from "@bms-carvolf/core/features/inventory/transfers/schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";

/** Create or edit a draft transfer; Send Now takes the goods out of stock in the same step. */
export function TransferForm({ options, transferId, defaults }: { options: TransferFormOptions; transferId?: string; defaults: TransferInput }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const form = useForm<TransferInput>({ resolver: zodResolver(transferSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const { register, control, handleSubmit, setError, formState } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" });
  const fromId = useWatch({ control, name: "fromBranchId" });
  const toId = useWatch({ control, name: "toBranchId" });

  const byId = useMemo(() => new Map(options.parts.map((p) => [p.id, p])), [options.parts]);
  const from = options.from.find((b) => b.id === fromId);
  const to = options.to.find((b) => b.id === toId);
  const blocked = Boolean(from && to && !sameGstin(from.gstin, to.gstin));
  // Only what this branch has free to send; a line already chosen stays listed.
  const chosen = new Set((lines ?? []).map((l) => l?.partId));
  const partOptions = options.parts
    .filter((p) => p.available[fromId] || chosen.has(p.id))
    .map((p) => ({ value: p.id, label: p.name, group: p.category || "Other Parts", sub: `${p.partNumber} · ${formatQty(p.available[fromId] ?? "0", p.unit)} available` }));

  function submit(values: TransferInput, intent: TransferInput["intent"]) {
    setProblem(null);
    startTransition(async () => {
      const r = await saveTransferAction(transferId ?? null, { ...values, intent });
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        setProblem(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/inventory/transfers/${r.data.id}`);
    });
  }

  return (
    <>
      <form method="post" onSubmit={handleSubmit((v) => submit(v, "draft"))} className="flex max-w-4xl flex-col gap-4" noValidate>
        <Card>
          <CardContent className="flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="From" required error={errors.fromBranchId?.message}>
                {(p) => <FormSelect {...p} control={control} name="fromBranchId" options={options.from.map((b) => ({ value: b.id, label: b.name }))} placeholder="Choose a branch" />}
              </FormField>
              <FormField label="To" required error={errors.toBranchId?.message}>
                {(p) => <FormSelect {...p} control={control} name="toBranchId" options={options.to.filter((b) => b.id !== fromId).map((b) => ({ value: b.id, label: b.name }))} placeholder="Choose a branch" />}
              </FormField>
            </div>
            {blocked && (
              <p role="alert" className="text-sm text-destructive">
                {GSTIN_MESSAGE}
              </p>
            )}
            <FormField label="Note" error={errors.note?.message} help="Printed on the delivery challan.">
              {(p) => <Input {...p} {...register("note")} maxLength={300} placeholder="With Ramesh, by the evening van" />}
            </FormField>
          </CardContent>
        </Card>
        <Card className="gap-0">
          <CardHeader className="pb-3">
            <CardTitle>Parts</CardTitle>
          </CardHeader>
          <ul className="flex flex-col">
            {fields.map((f, i) => {
              const e = errors.lines?.[i];
              const p = lines?.[i]?.partId ? byId.get(lines[i]!.partId) : undefined;
              return (
                <li key={f.id} className="grid grid-cols-[minmax(0,1fr)_40px] items-start gap-3 border-t border-border px-4 py-3 sm:grid-cols-[minmax(0,1fr)_160px_40px]">
                  <div className="col-span-2 flex flex-col gap-1 sm:col-span-1">
                    <Controller
                      control={control}
                      name={`lines.${i}.partId`}
                      render={({ field }) => (
                        <ComboboxInput
                          aria-label={`Part, line ${i + 1}`}
                          aria-invalid={e?.partId ? true : undefined}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={field.onChange}
                          options={partOptions}
                          placeholder="Search part no. or name"
                          emptyText="No part with free stock at this branch matches."
                        />
                      )}
                    />
                    {e?.partId?.message && <p className="text-sm text-destructive">{e.partId.message}</p>}
                  </div>
                  <div className="flex flex-col gap-1">
                    <Input {...register(`lines.${i}.quantity`)} aria-label={`Quantity, line ${i + 1}`} aria-invalid={e?.quantity ? true : undefined} inputMode="decimal" autoComplete="off" className="text-right tabular-nums" />
                    {e?.quantity?.message ? <p className="text-sm text-destructive">{e.quantity.message}</p> : p && <p className="text-right text-xs text-muted-foreground">{formatQty(p.available[fromId] ?? "0", p.unit)} available</p>}
                  </div>
                  <Button type="button" variant="ghost" size="icon-sm" className="mt-1 justify-self-end" aria-label={`Remove line ${i + 1}`} disabled={fields.length === 1} onClick={() => remove(i)}>
                    <Trash2 />
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 pt-3">
            <Button type="button" variant="outline" size="sm" onClick={() => append({ partId: "", quantity: "1" })}>
              <Plus />
              Add Part
            </Button>
            {typeof errors.lines?.message === "string" && <p className="text-sm text-destructive">{errors.lines.message}</p>}
          </div>
        </Card>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" asChild>
            <Link href={transferId ? `/inventory/transfers/${transferId}` : "/inventory/transfers"}>Cancel</Link>
          </Button>
          <Button type="submit" variant="outline" disabled={pending || blocked}>
            Save as Draft
          </Button>
          <Button type="button" disabled={pending || blocked} onClick={handleSubmit((v) => submit(v, "send"))}>
            {pending ? "Saving…" : "Send Now"}
          </Button>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
