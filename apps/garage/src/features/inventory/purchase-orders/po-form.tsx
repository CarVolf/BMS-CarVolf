"use client";

import { useMemo, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ComboboxInput, FormDatePicker, FormSelect, SelectInput } from "@/components/forms/fields";
import { formatRateBp, TAX_RATE_OPTIONS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { PAYMENT_TERM_OPTIONS } from "@bms-carvolf/core/features/inventory/suppliers/schemas";
import { formatINR } from "@bms-carvolf/utils/format";
import { savePurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/actions";
import { lineGross, paiseToInput, poTotals, purchaseOrderSchema, type PoLineInput, type PurchaseOrderInput } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import type { PoFormOptions } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";

const TERM_OPTIONS = [{ value: "", label: "Not set" }, ...PAYMENT_TERM_OPTIONS];

/** Forgiving parse for the live summary only; the server validates properly. */
function previewLine(l: Partial<PoLineInput> | undefined) {
  const q = /^\d+(\.\d{1,3})?$/.test(l?.quantity?.trim() ?? "") ? l!.quantity!.trim() : "0";
  const raw = (l?.unitCost ?? "").replace(/[₹,\s]/g, "");
  const cost = /^\d+(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : 0;
  const taxRate = Number(l?.taxRate) || 0;
  return { quantity: q, unitCost: cost, taxRate };
}

export function PurchaseOrderForm({
  options,
  poId,
  defaults,
  canPlace,
}: {
  options: PoFormOptions;
  /** Editing a draft when set. */
  poId?: string;
  defaults: PurchaseOrderInput;
  /** Inventory "edit" right: Place Order. */
  canPlace: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<PurchaseOrderInput>({
    resolver: zodResolver(purchaseOrderSchema, undefined, { raw: true }) as never,
    defaultValues: defaults,
  });
  const { register, handleSubmit, setError, control, formState, setValue, getValues } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" });
  const branchId = useWatch({ control, name: "branchId" });

  const partsById = useMemo(() => new Map(options.parts.map((p) => [p.id, p])), [options.parts]);
  const supplierOptions = useMemo(
    () => options.suppliers.filter((s) => s.isActive || s.id === defaults.supplierId).map((s) => ({ value: s.id, label: s.isDefault ? `${s.name} (default)` : s.name })),
    [options.suppliers, defaults.supplierId],
  );
  const branchOptions = useMemo(() => options.branches.map((b) => ({ value: b.id, label: b.name })), [options.branches]);
  const partOptions = useMemo(
    () =>
      options.parts.map((p) => ({
        value: p.id,
        label: p.name,
        group: p.category || "Other Parts",
        sub: [p.partNumber, p.fits, p.brand, options.trackQuantity ? `${p.available[branchId] ?? "0"} ${p.unit} available` : p.isAvailable ? "In stock" : "Out of stock"].filter(Boolean).join(" · "),
      })),
    [options.parts, options.trackQuantity, branchId],
  );

  const summary = poTotals((lines ?? []).map(previewLine));
  const blankCosts = (lines ?? []).filter((l) => l?.partId && !(l.unitCost ?? "").trim()).length;

  function rateOptions(current: string | undefined) {
    const rates: number[] = [...TAX_RATE_OPTIONS];
    const n = Number(current);
    if (current && !rates.includes(n)) rates.push(n);
    return rates.sort((a, b) => a - b).map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));
  }

  function submit(values: PurchaseOrderInput, intent: "draft" | "place") {
    startTransition(async () => {
      const result = await savePurchaseOrder(poId ?? null, { ...values, intent });
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) {
          setError(field as never, { message: messages[0] });
        }
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      unsaved.markSaved();
      router.push(`/inventory/purchase-orders/${result.data.id}`);
    });
  }

  return (
    <>
      <form method="post" onSubmit={handleSubmit((v) => submit(v, "draft"))} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]" noValidate>
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Order Details</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Supplier" help="Optional. You can choose it later." error={errors.supplierId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="supplierId"
                      render={({ field }) => (
                        <ComboboxInput
                          {...p}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(v) => {
                            field.onChange(v);
                            const terms = options.suppliers.find((s) => s.id === v)?.paymentTermsDays;
                            if (terms != null) setValue("paymentTermsDays", String(terms));
                          }}
                          options={supplierOptions}
                          placeholder="No supplier yet · search suppliers"
                          emptyText="No supplier by that name. Add it under Suppliers."
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="Deliver To" required error={errors.branchId?.message}>
                  {(p) => <FormSelect {...p} control={control} name="branchId" options={branchOptions} />}
                </FormField>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Expected Date" error={errors.expectedDate?.message}>
                  {(p) => <FormDatePicker {...p} control={control} name="expectedDate" fromYear={2020} />}
                </FormField>
                <FormField label="Payment Terms" error={errors.paymentTermsDays?.message}>
                  {(p) => <FormSelect {...p} control={control} name="paymentTermsDays" options={TERM_OPTIONS} placeholder="Not set" />}
                </FormField>
              </div>
            </CardContent>
          </Card>

          <Card className="gap-0">
            <CardHeader className="pb-3">
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <div
              aria-hidden
              className="hidden gap-3 px-4 pb-2 text-sm font-medium text-muted-foreground 2xl:grid 2xl:grid-cols-[minmax(0,1fr)_96px_120px_96px_112px_32px]"
            >
              <span>Part</span>
              <span>Quantity</span>
              <span>Unit Cost (₹)</span>
              <span>GST</span>
              <span className="text-right">Amount</span>
              <span />
            </div>
            <ul className="flex flex-col">
              {fields.map((f, i) => {
                const e = errors.lines?.[i];
                const l = lines?.[i];
                const p = l?.partId ? partsById.get(l.partId) : undefined;
                const pv = previewLine(l);
                return (
                  <li
                    key={f.id}
                    className="grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:grid-cols-[minmax(0,1fr)_96px_120px_96px_112px_32px] 2xl:items-start"
                  >
                    <div className="col-span-2 flex flex-col gap-1 2xl:col-span-1">
                      <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">Part</span>
                      <Controller
                        control={control}
                        name={`lines.${i}.partId`}
                        render={({ field }) => (
                          <ComboboxInput
                            aria-label={`Part, line ${i + 1}`}
                            aria-invalid={e?.partId ? true : undefined}
                            value={field.value}
                            onBlur={field.onBlur}
                            onChange={(v) => {
                              field.onChange(v);
                              const chosen = partsById.get(v);
                              if (!chosen) return;
                              setValue(`lines.${i}.taxRate`, String(chosen.taxRate));
                              if (!getValues(`lines.${i}.unitCost`)?.trim()) setValue(`lines.${i}.unitCost`, paiseToInput(chosen.purchasePrice));
                            }}
                            options={partOptions}
                            placeholder="Search part no. or name"
                            emptyText="No part matches. Add it in the Parts Catalogue."
                          />
                        )}
                      />
                      {e?.partId?.message && <p className="text-sm text-destructive">{e.partId.message}</p>}
                    </div>
                    <div className="flex flex-col gap-1">
                      <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">Quantity</span>
                      <Input
                        aria-label={`Quantity, line ${i + 1}`}
                        aria-invalid={e?.quantity ? true : undefined}
                        {...register(`lines.${i}.quantity`)}
                        inputMode="decimal"
                        className="tabular-nums"
                        placeholder={p?.unit ?? "Qty"}
                      />
                      {e?.quantity?.message && <p className="text-sm text-destructive">{e.quantity.message}</p>}
                    </div>
                    <div className="flex flex-col gap-1">
                      <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">Unit Cost (₹)</span>
                      <Input
                        aria-label={`Unit cost in rupees, line ${i + 1}`}
                        aria-invalid={e?.unitCost ? true : undefined}
                        {...register(`lines.${i}.unitCost`)}
                        inputMode="decimal"
                        className="tabular-nums"
                        placeholder="Supplier to fill"
                      />
                      {e?.unitCost?.message && <p className="text-sm text-destructive">{e.unitCost.message}</p>}
                    </div>
                    <div className="flex flex-col gap-1">
                      <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">GST</span>
                      <Controller
                        control={control}
                        name={`lines.${i}.taxRate`}
                        render={({ field }) => (
                          <SelectInput
                            aria-label={`GST rate, line ${i + 1}`}
                            aria-invalid={e?.taxRate ? true : undefined}
                            value={field.value}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            options={rateOptions(field.value)}
                          />
                        )}
                      />
                      {e?.taxRate?.message && <p className="text-sm text-destructive">{e.taxRate.message}</p>}
                    </div>
                    <p className="flex h-10 items-center self-end text-sm tabular-nums 2xl:justify-end 2xl:self-auto">
                      {pv.unitCost ? formatINR(lineGross(pv.quantity, pv.unitCost) / 100) : <span className="text-muted-foreground">—</span>}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="mt-1 justify-self-end"
                      aria-label={`Remove line ${i + 1}`}
                      disabled={fields.length === 1}
                      onClick={() => remove(i)}
                    >
                      <Trash2 />
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 pt-3">
              <Button type="button" variant="outline" size="sm" onClick={() => append({ partId: "", quantity: "1", unitCost: "", taxRate: "1800" })}>
                <Plus />
                Add Part
              </Button>
              {typeof errors.lines?.message === "string" && <p className="text-sm text-destructive">{errors.lines.message}</p>}
              {typeof errors.lines?.root?.message === "string" && <p className="text-sm text-destructive">{errors.lines.root.message}</p>}
            </div>
          </Card>

          <Card>
            <CardContent>
              <FormField label="Notes" error={errors.notes?.message} help="Printed on the purchase order.">
                {(p) => <Textarea {...p} {...register("notes")} rows={3} placeholder="Deliver before 11 AM. Call on arrival." />}
              </FormField>
            </CardContent>
          </Card>
        </div>

        <div className="lg:sticky lg:top-4 lg:self-start">
          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <dl className="flex flex-col gap-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Subtotal</dt>
                  <dd className="tabular-nums">{formatINR(summary.taxableAmount / 100)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">GST</dt>
                  <dd className="tabular-nums">{formatINR(summary.taxTotal / 100)}</dd>
                </div>
                {summary.roundOff !== 0 && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Round Off</dt>
                    <dd className="tabular-nums">{formatINR(summary.roundOff / 100)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-border pt-2 text-sm font-medium">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatINR(summary.total / 100)}</dd>
                </div>
              </dl>
              {blankCosts > 0 && (
                <p className="text-xs text-muted-foreground">
                  {blankCosts} item{blankCosts === 1 ? " has" : "s have"} no unit cost and count as ₹0 until the supplier prices {blankCosts === 1 ? "it" : "them"}.
                </p>
              )}
              <div className="flex flex-col gap-2">
                {canPlace && (
                  <Button type="button" disabled={pending} onClick={handleSubmit((v) => submit(v, "place"))}>
                    Place Order
                  </Button>
                )}
                <Button type="submit" variant="outline" disabled={pending}>
                  {pending ? "Saving…" : "Save as Draft"}
                </Button>
                <Button variant="ghost" asChild><Link href={poId ? `/inventory/purchase-orders/${poId}` : "/inventory/purchase-orders"}>Cancel</Link></Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
