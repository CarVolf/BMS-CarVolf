"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { LoadOnOpen } from "@/components/forms/load-on-open";
import { FormCombobox, SelectInput } from "@/components/forms/fields";
import { formatQty, isPositiveQty } from "@bms-carvolf/core/lib/quantity";
import { cn } from "@bms-carvolf/ui/utils";
import { adjustPartStock, loadAdjustableParts } from "@bms-carvolf/core/features/inventory/parts/actions";
import type { AdjustablePart } from "@bms-carvolf/core/features/inventory/parts/queries";
import { ADJUST_REASONS, adjustStockSchema, STOCK_REASON_LABELS, type AdjustStockInput } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { availableOf } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The one part on its own page; without it, every live part, read when the dialog opens. */
  parts?: AdjustablePart[];
  partId?: string;
  branchName: string;
};

export function AdjustStockDialog({ open, onOpenChange, parts, partId, branchName }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Adjust Stock</DialogTitle>
          <DialogDescription>Changes stock at {branchName} and writes a ledger entry.</DialogDescription>
        </DialogHeader>
        {parts ? (
          <AdjustStockForm parts={parts} partId={partId} onOpenChange={onOpenChange} />
        ) : (
          <LoadOnOpen load={loadAdjustableParts} label="Loading parts">
            {(all) => <AdjustStockForm parts={all} partId={partId} onOpenChange={onOpenChange} />}
          </LoadOnOpen>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AdjustStockForm({ parts, partId, onOpenChange }: { parts: AdjustablePart[]; partId?: string; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<AdjustStockInput>({
    resolver: zodResolver(adjustStockSchema, undefined, { raw: true }) as never,
    defaultValues: { partId: partId ?? "", direction: "add", quantity: "", reason: "correction", note: "" },
  });
  const { register, handleSubmit, setError, setValue, control, formState } = form;
  const errors = formState.errors;
  const selectedId = useWatch({ control, name: "partId" });
  const direction = useWatch({ control, name: "direction" });
  const quantity = useWatch({ control, name: "quantity" });
  const selected = parts.find((p) => p.id === selectedId);

  const partOptions = useMemo(() => parts.map((p) => ({ value: p.id, label: p.name, group: p.category || "Other Parts", sub: p.partNumber })), [parts]);
  const reasonOptions = ADJUST_REASONS[direction].map((r) => ({ value: r, label: STOCK_REASON_LABELS[r] }));

  function setDirection(next: "add" | "remove") {
    setValue("direction", next);
    setValue("reason", ADJUST_REASONS[next][0]);
  }

  function submit(values: AdjustStockInput) {
    setFormError(null);
    startTransition(async () => {
      const result = await adjustPartStock(values);
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) {
          setError(field as keyof AdjustStockInput, { message: messages[0] });
        }
        setFormError(result.message);
        return;
      }
      toast.success(result.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  const qtyLabel = selected && isPositiveQty(quantity) ? formatQty(quantity, selected.unit) : null;

  return (
    <>
      <form id="adjust-stock-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
        <FormField label="Part" required error={errors.partId?.message}>
          {(p) => <FormCombobox {...p} control={control} name="partId" options={partOptions} placeholder="Search by name or part number" />}
        </FormField>

        {selected && (
          <dl className="grid grid-cols-3 gap-2 rounded-md bg-background p-3">
            {[
              ["On Hand", selected.onHand],
              ["Reserved", selected.reserved],
              ["Available", availableOf(selected.onHand, selected.reserved)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-sm font-medium tabular-nums text-foreground">{formatQty(value!, selected.unit)}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-foreground" id="adjust-direction-label">
            Adjustment
          </span>
          <div role="radiogroup" aria-labelledby="adjust-direction-label" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            {(["add", "remove"] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={direction === d}
                onClick={() => setDirection(d)}
                className={cn(
                  "h-8 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  direction === d ? "border border-border bg-card text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {d === "add" ? "Add Stock" : "Remove Stock"}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Quantity" required error={errors.quantity?.message} help={selected ? `In ${selected.unit}; up to 3 decimals.` : undefined}>
            {(p) => <Input {...p} {...register("quantity")} inputMode="decimal" className="tabular-nums" autoComplete="off" />}
          </FormField>
          <FormField label="Reason" required error={errors.reason?.message}>
            {(p) => (
              <Controller
                control={control}
                name="reason"
                render={({ field }) => <SelectInput {...p} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={reasonOptions} />}
              />
            )}
          </FormField>
        </div>
        <FormField label="Note" error={errors.note?.message}>
          {(p) => <Textarea {...p} {...register("note")} rows={2} placeholder={direction === "remove" ? "e.g. Cracked during unpacking" : "e.g. Count corrected after audit"} />}
        </FormField>

        {formError && (
          <p role="alert" className="rounded-md border border-error/30 bg-error-subtle p-3 text-sm text-error-text">
            {formError}
          </p>
        )}
      </form>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" form="adjust-stock-form" variant={direction === "remove" ? "destructive" : "default"} disabled={pending}>
          {pending ? "Saving…" : qtyLabel ? `${direction === "add" ? "Add" : "Remove"} ${qtyLabel}` : direction === "add" ? "Add Stock" : "Remove Stock"}
        </Button>
      </DialogFooter>
    </>
  );
}
