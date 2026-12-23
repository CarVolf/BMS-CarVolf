"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Layers, Plus, Trash2 } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import { setBatchesAction } from "@bms-carvolf/core/features/inventory/batches/actions";
import { batchLabel, setBatchesSchema, type BatchView, type SetBatchesInput } from "@bms-carvolf/core/features/inventory/batches/schemas";
import { formatQty, fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { formatDate } from "@bms-carvolf/utils/format";
import { BatchFields } from "./batch-fields";

type Props = { partId: string; name: string; unit: string; branchName: string; onHand: string; batches: BatchView[]; canEdit: boolean };

/** A part's stock at this branch by batch, in the order it will be used. */
export function BatchesCard(props: Props) {
  const { batches, unit, branchName, onHand, canEdit } = props;
  const [open, setOpen] = useState(false);
  return (
    <Card className="mt-4 gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Batches</CardTitle>
        <CardDescription>At {branchName}, in the order they will be used.</CardDescription>
        {canEdit && toMilli(onHand) > 0 && (
          <CardAction>
            <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
              Set Batches
            </Button>
          </CardAction>
        )}
      </CardHeader>
      {batches.length === 0 ? (
        <EmptyState icon={Layers} title="No stock in any batch" description="Batches appear here as the part is received." />
      ) : (
        <Table label="Batches">
          <TableHeader>
            <TableRow className="border-t">
              <TableHead>Batch No.</TableHead>
              <TableHead>Expiry</TableHead>
              <TableHead className="text-right">On Hand</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {batches.map((b) => (
              <TableRow key={b.id}>
                <TableCell className={cn(b.batchNo ? "font-mono" : "text-muted-foreground")}>{batchLabel(b)}</TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                    {b.expiresOn ? formatDate(b.expiresOn) : "—"}
                    {b.expired ? <StatusBadge tone="error">Expired</StatusBadge> : b.soon && <StatusBadge tone="warning">Use Soon</StatusBadge>}
                  </span>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(b.onHand, unit)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Presence open={open}>{(o) => <SetBatchesDialog {...props} open={o} onOpenChange={setOpen} />}</Presence>
    </Card>
  );
}

function SetBatchesDialog({ partId, name, unit, branchName, onHand, batches, open, onOpenChange }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const start = batches.filter((b) => toMilli(b.onHand) > 0).map((b) => ({ batchNo: b.batchNo ?? "", expiresOn: b.expiresOn ?? "", quantity: b.onHand }));
  const { register, control, handleSubmit, setError, formState } = useForm<SetBatchesInput>({
    resolver: zodResolver(setBatchesSchema, undefined, { raw: true }) as never,
    defaultValues: { lines: start.length ? start : [{ batchNo: "", expiresOn: "", quantity: onHand }] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" });
  const sum = (lines ?? []).reduce((n, l) => n + (/^\d+(\.\d{1,3})?$/.test(l?.quantity?.trim() ?? "") ? toMilli(l.quantity.trim()) : 0), 0);
  const gap = toMilli(onHand) - sum;

  function submit(values: SetBatchesInput) {
    setProblem(null);
    startTransition(async () => {
      const r = await setBatchesAction(partId, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        setProblem(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="pr-6">Batches of {name}</DialogTitle>
          <DialogDescription>
            Split the {formatQty(onHand, unit)} at {branchName} into the batches on the shelf. Stock itself doesn&apos;t change; to correct it, use Adjust Stock first.
          </DialogDescription>
        </DialogHeader>
        <form id="set-batches" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-3" noValidate>
          <ul className="flex flex-col">
            {fields.map((f, i) => {
              const e = formState.errors.lines?.[i];
              return (
                <li key={f.id} className="grid grid-cols-[minmax(0,1fr)_36px] items-end gap-3 border-t border-border py-3 sm:grid-cols-[minmax(0,1fr)_110px_36px]">
                  <Controller
                    control={control}
                    name={`lines.${i}`}
                    render={({ field }) => <BatchFields name={`line ${i + 1}`} value={field.value} onChange={(v) => field.onChange({ ...field.value, ...v })} errors={e} className="col-span-2 sm:col-span-1" />}
                  />
                  <div className="flex flex-col gap-1">
                    <span aria-hidden className="text-xs text-muted-foreground">Quantity</span>
                    <Input {...register(`lines.${i}.quantity`)} aria-label={`Quantity, line ${i + 1}`} aria-invalid={e?.quantity ? true : undefined} inputMode="decimal" autoComplete="off" className="text-right tabular-nums" />
                    {e?.quantity?.message && <p className="text-sm text-destructive">{e.quantity.message}</p>}
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={fields.length === 1} onClick={() => remove(i)}>
                    <Trash2 />
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button type="button" variant="outline" size="sm" onClick={() => append({ batchNo: "", expiresOn: "", quantity: gap > 0 ? fromMilli(gap) : "" })}>
              <Plus />
              Add Batch
            </Button>
            <p aria-live="polite" className={cn("text-sm", gap === 0 ? "text-muted-foreground" : "text-destructive")}>
              {gap === 0 ? `Adds up to ${formatQty(onHand, unit)}` : gap > 0 ? `${formatQty(fromMilli(gap), unit)} still to place` : `${formatQty(fromMilli(-gap), unit)} too many`}
            </p>
          </div>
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
          <Button type="submit" form="set-batches" disabled={pending || gap !== 0}>
            {pending ? "Saving…" : "Save Batches"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
