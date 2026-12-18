"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Pencil, Percent, Plus, Trash2 } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { PresenceFor, useKept } from "@bms-carvolf/ui/presence-for";
import { Input } from "@bms-carvolf/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { deleteTaxRate, saveTaxRate } from "@bms-carvolf/core/features/settings/actions";
import { formatRateBp, TAX_RATE_OPTIONS, taxRateSchema, type TaxRateInput } from "@bms-carvolf/core/features/settings/settings-schemas";
import { markerColor } from "@bms-carvolf/core/config/status";

export type TaxRateRow = { id: string; category: string; hsnSac: string | null; rate: number; isDefault: boolean };

export function TaxRatesTable({ rows, canEdit }: { rows: TaxRateRow[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<TaxRateRow | null>(null);
  const [removing, setRemoving] = useState<TaxRateRow | null>(null);
  const removingShown = useKept(removing); // keeps the name on screen while the dialog fades out
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {rows.length === 0 ? (
          <EmptyState icon={Percent} title="No tax rates yet" description="Add categories such as Labour and Spare Parts so estimates pick the right GST." />
        ) : (
          <Table label="Tax rates">
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>HSN/SAC</TableHead>
                <TableHead className="text-right">GST Rate</TableHead>
                <TableHead>Default</TableHead>
                {canEdit && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.category}</TableCell>
                  <TableCell className="font-mono whitespace-nowrap">{r.hsnSac ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatRateBp(r.rate)}</TableCell>
                  <TableCell>{r.isDefault ? <StatusBadge tone={markerColor}>Default</StatusBadge> : null}</TableCell>
                  {canEdit && (
                    <TableCell className="py-1.5 text-right whitespace-nowrap">
                      <Button size="icon-sm" variant="ghost" aria-label={`Edit ${r.category}`} onClick={() => setEditing(r)}>
                        <Pencil />
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${r.category}`} onClick={() => setRemoving(r)}>
                        <Trash2 />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <PresenceFor value={editing}>{(kept, o) => <TaxRateDialog row={kept} open={o} onClose={() => setEditing(null)} />}</PresenceFor>

      <Dialog open={Boolean(removing)} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete tax rate {removingShown?.category}?</DialogTitle>
            <DialogDescription>Existing estimates and invoices keep the rate they were created with.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() =>
                removing &&
                startTransition(async () => {
                  const r = await deleteTaxRate(removing.id);
                  if (!r.ok) {
                    toast.error(r.message);
                    return;
                  }
                  toast.success(r.message);
                  setRemoving(null);
                  router.refresh();
                })
              }
            >
              Delete Tax Rate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Settings → Tax: opens the new tax rate dialog, in the tabs row. */
export function AddTaxRateButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Plus />
        Add Tax Rate
      </Button>
      <PresenceFor value={open ? "new" : null}>{(_, o) => <TaxRateDialog row={null} open={o} onClose={() => setOpen(false)} />}</PresenceFor>
    </>
  );
}

const RATE_OPTIONS = TAX_RATE_OPTIONS.map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));

function TaxRateDialog({ row, open, onClose }: { row: TaxRateRow | null; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<TaxRateInput>({
    resolver: zodResolver(taxRateSchema, undefined, { raw: true }) as never,
    defaultValues: row
      ? { category: row.category, hsnSac: row.hsnSac ?? "", rate: String(row.rate), isDefault: row.isDefault }
      : { category: "", hsnSac: "", rate: "1800", isDefault: false },
  });
  const { register, handleSubmit, setError, control, formState } = form;
  const errors = formState.errors;

  function submit(values: TaxRateInput) {
    startTransition(async () => {
      const result = await saveTaxRate(row?.id ?? null, values);
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) setError(field as keyof TaxRateInput, { message: messages[0] });
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{row ? "Edit Tax Rate" : "Add Tax Rate"}</DialogTitle>
          <DialogDescription>Confirm rates with your CA.</DialogDescription>
        </DialogHeader>
        <form id="tax-rate-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
          <FormField label="Category" required error={errors.category?.message}>
            {(p) => <Input {...p} {...register("category")} placeholder="Spare Parts" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="HSN/SAC" error={errors.hsnSac?.message}>
              {(p) => <Input {...p} {...register("hsnSac")} inputMode="numeric" maxLength={8} className="font-mono" placeholder="8708" />}
            </FormField>
            <FormField label="GST Rate" required error={errors.rate?.message}>
              {(p) => <FormSelect {...p} control={control} name="rate" options={RATE_OPTIONS} />}
            </FormField>
          </div>
          <Controller
            control={control}
            name="isDefault"
            render={({ field }) => (
              <label className="flex items-center gap-2 text-sm text-foreground">
                <Checkbox checked={Boolean(field.value)} onCheckedChange={(v) => field.onChange(Boolean(v))} aria-label="Use as the default rate for new lines" />
                Use as the default rate for new lines
              </label>
            )}
          />
          {errors.isDefault?.message && <p className="text-xs text-destructive">{errors.isDefault.message}</p>}
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="tax-rate-form" disabled={pending}>
            {pending ? "Saving…" : row ? "Save Tax Rate" : "Add Tax Rate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
