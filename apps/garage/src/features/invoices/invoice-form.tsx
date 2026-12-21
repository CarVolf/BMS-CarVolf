"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { Switch } from "@bms-carvolf/ui/switch";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ComboboxInput, DatePickerInput, SelectInput } from "@/components/forms/fields";
import { ChargeDescription } from "@/features/estimates/charge-description";
import { formatRateBp, TAX_RATE_OPTIONS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { paiseToInput } from "@bms-carvolf/core/features/estimates/schemas";
import { parseRupees } from "@bms-carvolf/core/features/payments/schemas";
import { formatINR, formatPricePaise } from "@bms-carvolf/utils/format";
import { formatQty, toMilli, unitName } from "@bms-carvolf/core/lib/quantity";
import { gstinChecksumValid } from "@bms-carvolf/core/lib/validation";
import { CustomerPicker } from "./customer-picker";
import { saveInvoice } from "@bms-carvolf/core/features/invoices/actions";
import { blankLine, invoiceSchema, LINE_KIND_LABELS, priceInvoice, type InvoiceInput, type InvoiceLineInput } from "@bms-carvolf/core/features/invoices/schemas";
import type { BillingCustomer, InvoiceFormOptions } from "@bms-carvolf/core/features/invoices/queries";
import { partSub, usePartFit } from "@/features/inventory/parts/part-fit";

const COLS = "2xl:grid-cols-[minmax(0,1fr)_96px_88px_112px_96px_96px_112px_32px]";

/** Forgiving parses for the live summary only; the server validates and recomputes. */
const money = (v: string | undefined) => parseRupees(v ?? "") ?? 0;
const qty = (v: string | undefined) => {
  const t = v?.trim() ?? "";
  return /^\d+(\.\d{1,3})?$/.test(t) ? t : "0";
};

function rateOptions(current: string | undefined) {
  const rates: number[] = [...TAX_RATE_OPTIONS];
  const n = Number(current);
  if (current && /^\d+$/.test(current) && !rates.includes(n)) rates.push(n);
  return rates.sort((a, b) => a - b).map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));
}

function Err({ message }: { message?: string }) {
  return message ? <p className="text-sm text-destructive">{message}</p> : null;
}

function CellLabel({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">
      {children}
    </span>
  );
}

function arrayMessage(e: FieldErrors<InvoiceInput>["lines"] | undefined): string | undefined {
  const x = e as { message?: unknown; root?: { message?: unknown } } | undefined;
  if (typeof x?.message === "string") return x.message;
  if (typeof x?.root?.message === "string") return x.root.message;
  return undefined;
}

export function InvoiceForm({
  invoiceId,
  job,
  initialCustomer,
  defaults,
  options,
  canIssue,
  canCreateCustomer,
  cancelHref,
}: {
  /** Editing a saved draft when set. */
  invoiceId?: string;
  /** A job's draft: customer and vehicle come from the job. */
  job?: { jobNumber: string; customerName: string; vehicle: string | null };
  initialCustomer?: BillingCustomer | null;
  defaults: InvoiceInput;
  options: InvoiceFormOptions;
  canIssue: boolean;
  canCreateCustomer: boolean;
  cancelHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmIssue, setConfirmIssue] = useState(false);
  const [picked, setPicked] = useState<BillingCustomer | null>(initialCustomer ?? null);
  const form = useForm<InvoiceInput>({
    resolver: zodResolver(invoiceSchema, undefined, { raw: true }) as never,
    defaultValues: defaults,
  });
  const { register, handleSubmit, setError, control, formState, setValue, getValues } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const lines = useFieldArray({ control, name: "lines" });
  // A line added with Add Service / Add Part opens its picker, cursor in the search box (on a phone,
  // the keyboard opens). The picker reads this only when it mounts; other appends reset it.
  const [justAdded, setJustAdded] = useState(false);
  const values = useWatch({ control }) as Partial<InvoiceInput>;
  const withGst = values.withGst ?? true;
  const interState = withGst && !!values.placeOfSupplyStateId && !!options.sellerStateId && values.placeOfSupplyStateId !== options.sellerStateId;

  const svcById = useMemo(() => new Map(options.services.map((s) => [s.id, s])), [options.services]);
  const partById = useMemo(() => new Map(options.parts.map((p) => [p.id, p])), [options.parts]);
  const stateOptions = useMemo(() => options.states.map((s) => ({ value: s.id, label: `${s.name} (${s.gstCode})` })), [options.states]);
  const serviceOptions = useMemo(
    () =>
      options.services
        .filter((s) => s.isActive || defaults.lines.some((d) => d.garageServiceId === s.id))
        .map((s) => ({ value: s.id, label: s.name, group: s.category || "Other Services", sub: formatPricePaise(s.unitPrice) })),
    [options.services, defaults.lines],
  );
  const chosenParts = new Set((values.lines ?? []).map((l) => l?.partId).filter(Boolean));
  // Parts that fit the car: the job's, or the counter sale's chosen vehicle (none: every part).
  const car = job ? options.car : (picked?.vehicles.find((v) => v.id === values.vehicleId)?.car ?? null);
  const onDoc = [...new Set([...defaults.lines.map((d) => d.partId), ...chosenParts].filter((id): id is string => Boolean(id)))];
  const listable = useMemo(() => options.parts.filter((p) => p.isActive || defaults.lines.some((d) => d.partId === p.id)), [options.parts, defaults.lines]);
  const fit = usePartFit(listable, car, onDoc);
  const partOptions = useMemo(() => fit.shown.map((p) => ({ value: p.id, label: p.name, group: p.category || "Other Parts", sub: partSub(p) })), [fit.shown]);

  const preview = (values.lines ?? []).map((l) => ({ quantity: qty(l?.quantity), unitPrice: money(l?.unitPrice), discount: money(l?.discount), taxRate: Number(l?.taxRate) || 0 }));
  const priced = priceInvoice(preview, { withGst, interState });
  const t = priced.totals;

  function stateForGstin(gstin: string | null | undefined) {
    if (!gstin || !gstinChecksumValid(gstin)) return null;
    return options.states.find((s) => s.gstCode === gstin.slice(0, 2))?.id ?? null;
  }

  function pickCustomer(c: BillingCustomer | null) {
    setPicked(c);
    setValue("customerId", c?.id ?? "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("vehicleId", c && c.vehicles.length === 1 ? c.vehicles[0]!.id : "");
    setValue("customerGstin", c?.gstin ?? "");
    setValue("placeOfSupplyStateId", stateForGstin(c?.gstin) ?? c?.stateId ?? options.sellerStateId ?? "");
  }

  function submit(v: InvoiceInput, intent: "draft" | "issue") {
    startTransition(async () => {
      const result = await saveInvoice(invoiceId ?? null, { ...v, intent });
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(result.message);
        setConfirmIssue(false);
        return;
      }
      toast.success(result.message);
      unsaved.markSaved();
      router.push(`/invoices/${result.data.id}`);
    });
  }

  const row = (label: string, paise: number, strong = false) => (
    <div className={strong ? "flex justify-between border-t border-border pt-2 text-sm font-medium" : "flex justify-between"}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
    </div>
  );

  return (
    <>
      <form method="post" onSubmit={handleSubmit((v) => submit(v, "draft"))} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]" noValidate>
        <div className="flex min-w-0 flex-col gap-4">
          {/* ---------- Bill to ---------- */}
          <Card>
            <CardHeader>
              <CardTitle>Bill To</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {job ? (
                <div className="rounded-md bg-background px-3 py-2">
                  <p className="text-sm font-medium text-foreground">{job.customerName}</p>
                  <p className="text-xs text-muted-foreground">
                    <span className="font-mono">{job.jobNumber}</span>
                    {job.vehicle ? ` · ${job.vehicle}` : ""}
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <CustomerPicker value={picked} onChange={pickCustomer} error={errors.customerId?.message} canCreateCustomer={canCreateCustomer} />
                  </div>
                  {picked && (
                    <FormField label="Vehicle" error={errors.vehicleId?.message} help="Optional for a counter sale.">
                      {(p) => (
                        <Controller
                          control={control}
                          name="vehicleId"
                          render={({ field }) => (
                            <SelectInput
                              {...p}
                              value={field.value}
                              onChange={field.onChange}
                              onBlur={field.onBlur}
                              options={[{ value: "", label: "No vehicle" }, ...picked.vehicles.map((v) => ({ value: v.id, label: v.label }))]}
                            />
                          )}
                        />
                      )}
                    </FormField>
                  )}
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Customer GSTIN" error={errors.customerGstin?.message} help="For B2B invoices. Sets the place of supply.">
                  {(p) => (
                    <Input
                      {...p}
                      {...register("customerGstin", {
                        onBlur: (e) => {
                          const s = stateForGstin(String(e.target.value).trim().toUpperCase());
                          if (s) setValue("placeOfSupplyStateId", s);
                        },
                      })}
                      className="font-mono uppercase"
                      autoComplete="off"
                      placeholder="15-character GSTIN"
                    />
                  )}
                </FormField>
                <FormField label="Place of Supply" required error={errors.placeOfSupplyStateId?.message} help={interState ? "Different state from the branch: IGST applies." : "Same state as the branch: CGST + SGST."}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="placeOfSupplyStateId"
                      render={({ field }) => (
                        <ComboboxInput {...p} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={stateOptions} placeholder="Search state" emptyText="No state by that name." />
                      )}
                    />
                  )}
                </FormField>
              </div>
            </CardContent>
          </Card>

          {/* ---------- Items ---------- */}
          <Card className="gap-0">
            <CardHeader className="pb-3">
              <CardTitle>Items</CardTitle>
            </CardHeader>
            {lines.fields.length > 0 && (
              <div aria-hidden className={`hidden gap-3 px-4 pb-2 text-sm font-medium text-muted-foreground 2xl:grid ${COLS}`}>
                {["Item", "HSN/SAC", "Qty", "Rate (₹)", "Discount (₹)", "GST", "Amount", ""].map((l, i) => (
                  <span key={i} className={l === "Amount" ? "text-right" : undefined}>
                    {l}
                  </span>
                ))}
              </div>
            )}
            <ul className="flex flex-col">
              {lines.fields.map((f, i) => {
                const e = errors.lines?.[i];
                const l = (values.lines?.[i] ?? f) as InvoiceLineInput;
                const p = l.partId ? partById.get(l.partId) : undefined;
                const catalogue = l.kind === "service" && l.custom === false;
                const isPart = l.kind === "part" && (!!f.partId || !job || !f.description);
                const want = toMilli(qty(l.quantity));
                const have = p ? Math.max(toMilli(p.available), 0) : 0;
                const amount = priced.lines[i]?.taxableAmount ?? 0;
                return (
                  <li key={f.id} className={`grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:items-start ${COLS}`}>
                    <div className="col-span-2 flex flex-col gap-1 2xl:col-span-1">
                      <CellLabel>{LINE_KIND_LABELS[l.kind]}</CellLabel>
                      {isPart ? (
                        <Controller
                          control={control}
                          name={`lines.${i}.partId`}
                          render={({ field }) => (
                            <ComboboxInput
                              aria-label={`Part, line ${i + 1}`}
                              autoOpen={justAdded && i === lines.fields.length - 1}
                              aria-invalid={e?.partId ? true : undefined}
                              value={field.value}
                              onBlur={field.onBlur}
                              onChange={(v) => {
                                field.onChange(v);
                                const chosen = partById.get(v);
                                if (!chosen) return;
                                setValue(`lines.${i}.description`, chosen.name);
                                setValue(`lines.${i}.unit`, chosen.unit);
                                setValue(`lines.${i}.hsnSac`, chosen.hsnCode ?? "");
                                setValue(`lines.${i}.unitPrice`, paiseToInput(chosen.sellingPrice));
                                setValue(`lines.${i}.taxRate`, String(chosen.taxRate));
                              }}
                              options={partOptions.map((o) => ({ ...o, disabled: o.value !== field.value && chosenParts.has(o.value) }))}
                              footer={fit.footer}
                              placeholder="Search part no., name or car"
                              emptyText="No part matches. Add it in the Parts Catalogue first."
                            />
                          )}
                        />
                      ) : catalogue ? (
                        <Controller
                          control={control}
                          name={`lines.${i}.garageServiceId`}
                          render={({ field }) => (
                            <ComboboxInput
                              aria-label={`Service, line ${i + 1}`}
                              autoOpen={justAdded && i === lines.fields.length - 1}
                              aria-invalid={e?.garageServiceId ? true : undefined}
                              value={field.value}
                              onBlur={field.onBlur}
                              onChange={(v) => {
                                field.onChange(v);
                                const s = svcById.get(v);
                                if (!s) return;
                                setValue(`lines.${i}.description`, s.name);
                                setValue(`lines.${i}.hsnSac`, s.sacCode ?? "");
                                setValue(`lines.${i}.unitPrice`, paiseToInput(s.unitPrice));
                                setValue(`lines.${i}.taxRate`, String(s.taxRate));
                              }}
                              options={serviceOptions}
                              placeholder="Search the service catalogue"
                              emptyText="No service by that name. Add a custom line instead."
                            />
                          )}
                        />
                      ) : (
                        <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2">
                          <Controller
                            control={control}
                            name={`lines.${i}.kind`}
                            render={({ field }) => (
                              <SelectInput
                                aria-label={`Line type, line ${i + 1}`}
                                value={field.value}
                                onChange={field.onChange}
                                options={(["service", "labour", "other", ...(l.kind === "part" ? (["part"] as const) : [])] as const).map((k) => ({ value: k, label: LINE_KIND_LABELS[k] }))}
                              />
                            )}
                          />
                          {l.kind === "labour" || l.kind === "other" ? (
                            <Controller
                              control={control}
                              name={`lines.${i}.description`}
                              render={({ field }) => (
                                <ChargeDescription
                                  aria-label={`Description, line ${i + 1}`}
                                  aria-invalid={e?.description ? true : undefined}
                                  value={field.value ?? ""}
                                  onChange={field.onChange}
                                  onBlur={field.onBlur}
                                  placeholder="Labour Charge or your own"
                                />
                              )}
                            />
                          ) : (
                            <Input aria-label={`Description, line ${i + 1}`} aria-invalid={e?.description ? true : undefined} {...register(`lines.${i}.description`)} placeholder="e.g. Wheel alignment" />
                          )}
                        </div>
                      )}
                      <Err message={e?.partId?.message ?? e?.garageServiceId?.message ?? e?.description?.message} />
                      {!job && p && want > 0 && p.trackQuantity && have < want && (
                        <p className="text-xs text-warning-text">
                          Only {formatQty(p.available, p.unit)} in stock. Issuing needs enough stock at this branch.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <CellLabel>HSN/SAC</CellLabel>
                      <Input aria-label={`HSN or SAC, line ${i + 1}`} aria-invalid={e?.hsnSac ? true : undefined} {...register(`lines.${i}.hsnSac`)} inputMode="numeric" className="font-mono" placeholder="—" />
                      <Err message={e?.hsnSac?.message} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <CellLabel>Qty</CellLabel>
                      <Input aria-label={`Quantity, line ${i + 1}`} aria-invalid={e?.quantity ? true : undefined} {...register(`lines.${i}.quantity`)} inputMode="decimal" className="tabular-nums" placeholder={unitName(l.unit) || "Qty"} />
                      <Err message={e?.quantity?.message} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <CellLabel>Rate (₹)</CellLabel>
                      <Input aria-label={`Rate in rupees, line ${i + 1}`} aria-invalid={e?.unitPrice ? true : undefined} {...register(`lines.${i}.unitPrice`)} inputMode="decimal" className="tabular-nums" placeholder="0" />
                      <Err message={e?.unitPrice?.message} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <CellLabel>Discount (₹)</CellLabel>
                      <Input aria-label={`Discount in rupees, line ${i + 1}`} aria-invalid={e?.discount ? true : undefined} {...register(`lines.${i}.discount`)} inputMode="decimal" className="tabular-nums" placeholder="0" />
                      <Err message={e?.discount?.message} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <CellLabel>GST</CellLabel>
                      <Controller
                        control={control}
                        name={`lines.${i}.taxRate`}
                        render={({ field }) => (
                          <SelectInput aria-label={`GST rate, line ${i + 1}`} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={rateOptions(field.value)} disabled={!withGst} />
                        )}
                      />
                      <Err message={e?.taxRate?.message} />
                    </div>
                    <p className="flex h-10 items-center self-end text-sm tabular-nums 2xl:justify-end 2xl:self-auto">
                      <span className="sr-only">Amount before tax </span>
                      {formatINR(amount / 100)}
                    </p>
                    <Button type="button" variant="ghost" size="icon-sm" className="mt-1 justify-self-end" aria-label={`Remove line ${i + 1}`} onClick={() => lines.remove(i)}>
                      <Trash2 />
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 pt-3">
              {serviceOptions.length > 0 && (
                <Button type="button" variant="outline" size="sm" onClick={() => {
                  lines.append({ ...blankLine("service"), custom: false }, { shouldFocus: false });
                  setJustAdded(true);
                }}>
                  <Plus />
                  Add Service
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" onClick={() => {
                lines.append(blankLine("part"), { shouldFocus: false });
                setJustAdded(true);
              }}>
                <Plus />
                Add Part
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => {
                setJustAdded(false);
                lines.append({ ...blankLine("labour") });
              }}>
                <Plus />
                Add Custom Line
              </Button>
              <Err message={arrayMessage(errors.lines)} />
            </div>
            {!job && <p className="px-4 pt-2 text-xs text-muted-foreground">Parts on a counter sale leave stock at this branch when the invoice is issued.</p>}
          </Card>

          <Card>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <FormField label="Notes" error={errors.notes?.message} help="Printed on the invoice.">
                {(p) => <Textarea {...p} {...register("notes")} rows={4} placeholder="Next service due at 55,000 km." />}
              </FormField>
              <FormField label="Terms" error={errors.terms?.message} help="Defaults from Settings → Documents.">
                {(p) => <Textarea {...p} {...register("terms")} rows={4} />}
              </FormField>
            </CardContent>
          </Card>
        </div>

        {/* ---------- Summary ---------- */}
        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="with-gst">With GST</Label>
                  <p className="text-xs text-muted-foreground">{withGst ? "Tax Invoice" : "Payment Memo, no GST charged"}</p>
                </div>
                <Controller control={control} name="withGst" render={({ field }) => <Switch id="with-gst" checked={field.value} onCheckedChange={field.onChange} />} />
              </div>
              <FormField label="Due Date" error={errors.dueDate?.message} help="Blank: due on the day it is issued.">
                {(p) => (
                  <Controller
                    control={control}
                    name="dueDate"
                    render={({ field }) => <DatePickerInput {...p} value={field.value} onChange={field.onChange} onBlur={field.onBlur} fromYear={new Date().getFullYear()} />}
                  />
                )}
              </FormField>

              <dl className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
                {row("Subtotal", t.subtotal)}
                {t.discount > 0 && row("Discount", -t.discount)}
                {t.discount > 0 && row("Taxable Value", t.taxableAmount)}
                {withGst &&
                  (interState ? (
                    row("IGST", t.igst)
                  ) : (
                    <>
                      {row("CGST", t.cgst)}
                      {row("SGST", t.sgst)}
                    </>
                  ))}
                {t.roundOff !== 0 && row("Round Off", t.roundOff)}
                {row("Total", t.total, true)}
              </dl>
              <div className="flex flex-col gap-2">
                {canIssue && (
                  <Button
                    type="button"
                    disabled={pending}
                    onClick={handleSubmit(() => setConfirmIssue(true))}
                  >
                    {withGst ? "Issue Invoice" : "Issue Payment Memo"}
                  </Button>
                )}
                <Button type="submit" variant="outline" disabled={pending}>
                  {pending ? "Saving…" : "Save Draft"}
                </Button>
                <Button variant="ghost" asChild><Link href={cancelHref}>Cancel</Link></Button>
              </div>
              <p className="text-xs text-muted-foreground">The number is assigned when the invoice is issued. Issued invoices can&apos;t be edited; void and reissue to correct one.</p>
            </CardContent>
          </Card>
        </div>

        <Dialog open={confirmIssue} onOpenChange={setConfirmIssue}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{withGst ? "Issue this invoice?" : "Issue this payment memo?"}</DialogTitle>
              <DialogDescription>
                {formatINR(t.total / 100)} to {job?.customerName ?? picked?.name ?? "the customer"}. It gets the next {withGst ? "INV" : "PM"} number and can&apos;t be edited afterwards.
                {!job && (values.lines ?? []).some((l) => l?.kind === "part") ? " Parts leave stock at this branch." : ""}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild><Button variant="ghost">Not Yet</Button></DialogClose>
              <Button disabled={pending} onClick={() => submit(getValues(), "issue")}>
                {pending ? "Issuing…" : withGst ? "Issue Invoice" : "Issue Payment Memo"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </form>
      {unsaved.dialog}
    </>
  );
}
