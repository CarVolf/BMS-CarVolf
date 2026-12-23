"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { ComboboxInput, FormDatePicker, FormSelect, SelectInput } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { isInterState, paiseToInput } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { saveBillAction, unbilledAction } from "@bms-carvolf/core/features/inventory/supplier-bills/actions";
import { billLineTotal, billTotals, dueDateFor, MAX_ROUND_OFF } from "@bms-carvolf/core/features/inventory/supplier-bills/money";
import type { BillFormOptions } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { previewBillLine, supplierBillSchema, type SupplierBillInput } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import type { Unbilled } from "@bms-carvolf/core/features/inventory/supplier-bills/statement";
import { parseRupees } from "@bms-carvolf/core/features/payments/schemas";
import { formatRateBp, TAX_RATE_OPTIONS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

const BLANK = { purchaseOrderLineId: "", stockMovementId: "", description: "", quantity: "1", unitCost: "", taxRate: "1800" };
const sourceOf = (l: { purchaseOrderLineId?: string; stockMovementId?: string } | undefined) => l?.purchaseOrderLineId || l?.stockMovementId || "";

function rateOptions(current: string | undefined) {
  const rates: number[] = [...TAX_RATE_OPTIONS];
  const n = Number(current);
  if (current && !rates.includes(n)) rates.push(n);
  return rates.sort((a, b) => a - b).map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));
}

export function SupplierBillForm({ options, billId, defaults, received, canPost }: { options: BillFormOptions; billId?: string; defaults: SupplierBillInput; received: Unbilled[]; canPost: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [goods, setGoods] = useState(received);
  const form = useForm<SupplierBillInput>({ resolver: zodResolver(supplierBillSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const { control, register, handleSubmit, setError, setValue, getValues, formState } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const { fields, append, remove, replace } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" }) ?? [];
  const interState = useWatch({ control, name: "interState" });
  const printed = parseRupees(useWatch({ control, name: "total" }) ?? "");

  const supplierId = useWatch({ control, name: "supplierId" });
  const billDate = useWatch({ control, name: "billDate" });
  const terms = options.suppliers.find((s) => s.id === supplierId)?.paymentTermsDays;
  const dueHelp =
    supplierId && /^\d{4}-\d{2}-\d{2}$/.test(billDate ?? "")
      ? `If blank: ${formatDate(dueDateFor(billDate, terms))}, ${terms ? `${terms} days from the bill` : "as the supplier has no payment terms"}.`
      : "If blank, the supplier's payment terms decide.";

  const summary = billTotals(lines.map(previewBillLine), interState, printed);
  const exact = summary.taxableAmount + summary.taxTotal;
  const offBy = Math.abs(summary.roundOff) > MAX_ROUND_OFF;
  const used = new Set(lines.map(sourceOf));
  const left = goods.filter((u) => !used.has(u.id));

  /** Another supplier or branch: other goods, so the lines taken from the old list go. */
  function changeParty(next: { supplierId?: string; branchId?: string }) {
    const supplierId = next.supplierId ?? getValues("supplierId");
    const branchId = next.branchId ?? getValues("branchId");
    const s = options.suppliers.find((x) => x.id === supplierId);
    setValue("interState", isInterState(s?.gstin, options.branches.find((b) => b.id === branchId)?.gstin));
    const own = getValues("lines").filter((l) => !sourceOf(l));
    replace(own.length ? own : [BLANK]);
    setGoods([]);
    if (!supplierId || !branchId) return;
    startTransition(async () => {
      const found = await unbilledAction(supplierId, branchId, billId);
      // They may have picked someone else while this loaded.
      if (getValues("supplierId") === supplierId && getValues("branchId") === branchId) setGoods(found);
    });
  }
  function take(items: Unbilled[]) {
    const rows = items.map((u) => ({ ...BLANK, [u.source]: u.id, description: u.name, quantity: u.quantity, unitCost: paiseToInput(u.unitCost), taxRate: String(u.taxRate) }));
    // Drop the untouched blank line the form opens with.
    const kept = getValues("lines").filter((l) => sourceOf(l) || l.description.trim() || (l.unitCost ?? "").trim());
    replace([...kept, ...rows]);
  }
  function submit(values: SupplierBillInput, intent: "draft" | "post") {
    startTransition(async () => {
      const r = await saveBillAction(billId ?? null, { ...values, intent });
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/supplier-bills/${r.data.id}`);
    });
  }

  return (
    <>
      <form method="post" noValidate onSubmit={handleSubmit((v) => submit(v, "draft"))} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Bill Details</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Supplier" required error={errors.supplierId?.message}>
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
                            changeParty({ supplierId: v });
                          }}
                          options={options.suppliers.map((s) => ({ value: s.id, label: s.name }))}
                          placeholder="Search suppliers"
                          emptyText="No supplier by that name. Add it under Inventory, Suppliers."
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="Branch" required error={errors.branchId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="branchId"
                      render={({ field }) => (
                        <SelectInput
                          {...p}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(v) => {
                            field.onChange(v);
                            changeParty({ branchId: v });
                          }}
                          options={options.branches.map((b) => ({ value: b.id, label: b.name }))}
                        />
                      )}
                    />
                  )}
                </FormField>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField label="Supplier's Bill No." required error={errors.supplierBillNo?.message}>
                  {(p) => <Input {...p} {...register("supplierBillNo")} autoComplete="off" />}
                </FormField>
                <FormField label="Bill Date" required error={errors.billDate?.message}>
                  {(p) => (
                    <FormDatePicker {...p} control={control} name="billDate" fromYear={2020} />
                  )}
                </FormField>
                <FormField label="Due Date" error={errors.dueDate?.message} help={dueHelp}>
                  {(p) => <FormDatePicker {...p} control={control} name="dueDate" fromYear={2020} />}
                </FormField>
              </div>
              <div className="flex items-center gap-2">
                <Controller control={control} name="interState" render={({ field }) => <Checkbox id="inter-state" checked={field.value} onCheckedChange={(on) => field.onChange(on === true)} />} />
                <Label htmlFor="inter-state">Supplier charged IGST (from another state)</Label>
              </div>
            </CardContent>
          </Card>

          {left.length > 0 && (
            <Card className="gap-0 pb-0">
              <CardHeader className="pb-3">
                <CardTitle>Received, Not Billed</CardTitle>
                <CardDescription>Goods from this supplier that aren&apos;t on a bill yet. Add the ones this bill is for.</CardDescription>
              </CardHeader>
              <ul className="max-h-80 overflow-y-auto">
                {left.map((u) => (
                  <li key={u.id} className="flex items-center gap-3 border-t border-border px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{u.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {u.from} · {formatQty(u.quantity, u.unit)}
                        {u.unitCost != null && ` at ${formatINR(u.unitCost / 100)}`}
                      </p>
                    </div>
                    <Button type="button" size="sm" variant="outline" aria-label={`Add ${u.name} from ${u.from}`} onClick={() => take([u])}>
                      Add
                    </Button>
                  </li>
                ))}
              </ul>
              {left.length > 1 && (
                <div className="border-t border-border px-4 py-3">
                  <Button type="button" size="sm" variant="ghost" onClick={() => take(left)}>
                    Add All {left.length}
                  </Button>
                </div>
              )}
            </Card>
          )}

          <Card className="gap-0">
            <CardHeader className="pb-3">
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <ul className="flex flex-col">
              {fields.map((f, i) => {
                const e = errors.lines?.[i];
                const l = lines[i];
                const from = goods.find((u) => u.id === sourceOf(l));
                const pv = previewBillLine(l);
                return (
                  <li key={f.id} className="grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:grid-cols-[minmax(0,1fr)_96px_120px_96px_156px] 2xl:items-start">
                    <FormField label="Item" className="col-span-2 2xl:col-span-1" error={e?.description?.message} help={from ? `Received on ${from.from}: ${formatQty(from.quantity, from.unit)}` : undefined}>
                      {(p) => <Input {...p} {...register(`lines.${i}.description`)} placeholder="Part or charge, such as freight" />}
                    </FormField>
                    <FormField label="Quantity" error={e?.quantity?.message}>
                      {(p) => <Input {...p} {...register(`lines.${i}.quantity`)} inputMode="decimal" className="tabular-nums" />}
                    </FormField>
                    <FormField label="Price (₹)" error={e?.unitCost?.message}>
                      {(p) => <Input {...p} {...register(`lines.${i}.unitCost`)} inputMode="decimal" className="tabular-nums" placeholder="Before GST" />}
                    </FormField>
                    <FormField label="GST" error={e?.taxRate?.message}>
                      {(p) => <FormSelect {...p} control={control} name={`lines.${i}.taxRate`} options={rateOptions(l?.taxRate)} />}
                    </FormField>
                    <div className="flex flex-col gap-2">
                      <span className="text-sm leading-none font-medium">Amount</span>
                      <div className="flex h-10 items-center justify-between gap-2 text-sm tabular-nums">
                        {pv.unitCost ? formatINR(billLineTotal(pv) / 100) : "—"}
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove line ${i + 1}`} disabled={fields.length === 1} onClick={() => remove(i)}>
                          <Trash2 />
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 pt-3">
              <Button type="button" variant="outline" size="sm" onClick={() => append(BLANK)}>
                <Plus />
                Add Line
              </Button>
              {typeof errors.lines?.message === "string" && <p className="text-sm text-destructive">{errors.lines.message}</p>}
            </div>
          </Card>

          <Card>
            <CardContent>
              <FormField label="Note" error={errors.note?.message}>
                {(p) => <Textarea {...p} {...register("note")} rows={2} />}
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
                {(
                  [
                    ["Subtotal", summary.taxableAmount],
                    ...(interState ? [["IGST", summary.igst]] : [["CGST", summary.cgst], ["SGST", summary.sgst]]),
                    ...(summary.roundOff && !offBy ? [["Round Off", summary.roundOff]] : []),
                  ] as [string, number][]
                ).map(([label, paise]) => (
                  <div key={label} className="flex justify-between">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
                  </div>
                ))}
                <div className="flex justify-between border-t border-border pt-2 font-medium">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatINR((offBy ? exact : summary.total) / 100)}</dd>
                </div>
              </dl>
              <FormField label="Total on the Bill (₹)" error={errors.total?.message} help="As printed. Blank uses the total above.">
                {(p) => <Input {...p} {...register("total")} inputMode="decimal" className="tabular-nums" />}
              </FormField>
              {offBy && (
                <p role="status" className="text-sm text-warning-text">
                  The bill says {formatINR(summary.total / 100)}, {formatINR(Math.abs(summary.roundOff) / 100)} {summary.roundOff > 0 ? "more" : "less"} than the lines. Check the quantities, prices and GST.
                </p>
              )}
              <div className="flex flex-col gap-2">
                {canPost && (
                  <Button type="button" disabled={pending} onClick={handleSubmit((v) => submit(v, "post"))}>
                    {pending ? "Saving…" : "Post Bill"}
                  </Button>
                )}
                <Button type="submit" variant="outline" disabled={pending}>
                  Save as Draft
                </Button>
                <Button variant="ghost" asChild>
                  <Link href={billId ? `/supplier-bills/${billId}` : "/supplier-bills"}>Cancel</Link>
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">Posting makes the bill payable. It can&apos;t be edited after that. Stock doesn&apos;t change.</p>
            </CardContent>
          </Card>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
