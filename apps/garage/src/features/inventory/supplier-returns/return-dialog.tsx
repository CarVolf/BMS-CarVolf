"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Undo2 } from "lucide-react";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { createReturnAction } from "@bms-carvolf/core/features/inventory/supplier-returns/actions";
import { RETURN_REASON_LABELS, RETURN_REASONS, supplierReturnSchema, type SupplierReturnInput } from "@bms-carvolf/core/features/inventory/supplier-returns/schemas";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { formatINR } from "@bms-carvolf/utils/format";

/** `left`: received less what already went back. */
export type ReturnableLine = { id: string; partName: string; partNumber: string; unit: string; left: string; unitCost: number | null };
type Props = { source: SupplierReturnInput["source"]; supplierName: string; tracked: boolean; lines: ReturnableLine[] };

const REASONS = RETURN_REASONS.map((r) => ({ value: r, label: RETURN_REASON_LABELS[r] }));

/** Return goods from an order's page, or from one row of Part In. */
export function ReturnButton({ compact = false, ...props }: Props & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "sm" : "default"}
        aria-label={compact ? `Return ${props.lines[0]?.partName}` : undefined}
        onClick={(e) => {
          e.stopPropagation(); // a table row opens its part
          setOpen(true);
        }}
      >
        <Undo2 />
        {compact ? "Return" : "Return Items"}
      </Button>
      <Presence open={open}>{(o) => <ReturnDialog {...props} open={o} onOpenChange={setOpen} />}</Presence>
    </>
  );
}

function ReturnDialog({ source, supplierName, tracked, lines, open, onOpenChange }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const form = useForm<SupplierReturnInput>({
    resolver: zodResolver(supplierReturnSchema, undefined, { raw: true }) as never,
    // Several parts start blank: usually only one goes back.
    defaultValues: { source, reason: "" as never, note: "", lines: lines.map((l) => ({ lineId: l.id, quantity: lines.length === 1 ? l.left : "" })) },
  });
  const { register, control, handleSubmit, setError, clearErrors, formState } = form;
  const errors = formState.errors;

  function submit(values: SupplierReturnInput) {
    setProblem(null);
    let bad = false;
    values.lines.forEach((v, i) => {
      if (toMilli(v.quantity?.trim() || "0") > toMilli(lines[i]!.left)) {
        setError(`lines.${i}.quantity`, { message: `Up to ${lines[i]!.left} can go back.` });
        bad = true;
      }
    });
    if (bad) return;
    startTransition(async () => {
      const r = await createReturnAction(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        setProblem(r.message);
        return;
      }
      toast.success(r.message);
      router.push(`/inventory/returns/${r.data.id}`);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle className="pr-6">Return to {supplierName}</DialogTitle>
          <DialogDescription>{tracked ? "Record this when the goods leave: they come out of stock now." : "Record this when the goods leave. Quantities aren't counted here, so mark the part Out of Stock if none are left."}</DialogDescription>
        </DialogHeader>
        <form id="return-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
          <ul className="flex flex-col border-b border-border">
            {lines.map((l, i) => {
              const e = errors.lines?.[i]?.quantity;
              return (
                <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_120px] items-start gap-3 border-t border-border py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{l.partName}</p>
                    <p className="text-sm text-muted-foreground">
                      <span className="font-mono text-xs">{l.partNumber}</span> · up to {formatQty(l.left, l.unit)} · {l.unitCost === null ? "no price recorded" : `${formatINR(l.unitCost / 100)} each`}
                    </p>
                  </div>
                  <div className="flex flex-col gap-1">
                    <input type="hidden" {...register(`lines.${i}.lineId`)} />
                    <Input {...register(`lines.${i}.quantity`, { onChange: () => clearErrors(`lines.${i}.quantity`) })} aria-label={`Quantity to return, ${l.partName}`} aria-invalid={e ? true : undefined} inputMode="decimal" autoComplete="off" placeholder="0" className="text-right tabular-nums" />
                    {e?.message && <p className="text-sm text-destructive">{e.message}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <FormField label="Reason" required error={errors.reason?.message}>
            {(p) => <FormSelect {...p} control={control} name="reason" options={REASONS} placeholder="Choose a reason" />}
          </FormField>
          <FormField label="Note" error={errors.note?.message}>
            {(p) => <Input {...p} {...register("note")} maxLength={300} placeholder="Box was open, two pads cracked" />}
          </FormField>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button type="submit" form="return-form" disabled={pending}>
            {pending ? "Saving…" : "Record Return"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
