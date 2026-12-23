"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FormField } from "@/components/forms/form-field";
import { FormDatePicker, FormSelect } from "@/components/forms/fields";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { payBillsAction } from "@bms-carvolf/core/features/inventory/supplier-bills/actions";
import type { Payable } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { supplierPaymentSchema, type SupplierPaymentFormInput } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import { paiseToRupeesInput, parseRupees, PAYMENT_METHOD_OPTIONS, referenceField } from "@bms-carvolf/core/features/payments/schemas";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

/** One payment to a supplier, split over the bills it covers. The payment is what the amounts add up to. */
export function PayBillsForm({ supplier, bills, today, billId }: Payable & { billId?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { control, register, handleSubmit, setError, setValue, formState } = useForm<SupplierPaymentFormInput>({
    resolver: zodResolver(supplierPaymentSchema, undefined, { raw: true }) as never,
    defaultValues: {
      supplierId: supplier.id,
      method: "bank_transfer",
      reference: "",
      paidOn: today,
      note: "",
      allocations: bills.map((b) => ({ billId: b.id, amount: b.id === billId ? paiseToRupeesInput(b.owed) : "" })),
    },
  });
  const errors = formState.errors;
  const reference = referenceField(useWatch({ control, name: "method" }));
  const amounts = useWatch({ control, name: "allocations" }) ?? [];
  const total = amounts.reduce((n, a) => n + (parseRupees(a?.amount ?? "") ?? 0), 0);

  function submit(v: SupplierPaymentFormInput) {
    const over = bills.findIndex((b, i) => (parseRupees(v.allocations[i]!.amount) ?? 0) > b.owed);
    if (over >= 0) return setError(`allocations.${over}.amount`, { message: `Only ${formatINR(bills[over]!.owed / 100)} is owed.` });
    startTransition(async () => {
      const r = await payBillsAction(v);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.push(billId ? `/supplier-bills/${billId}` : "/supplier-bills/payments");
    });
  }

  return (
    <form method="post" noValidate onSubmit={handleSubmit(submit)} className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="gap-0">
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle>Bills</CardTitle>
          {bills.length > 1 && (
            <Button type="button" size="sm" variant="ghost" onClick={() => bills.forEach((b, i) => setValue(`allocations.${i}.amount`, paiseToRupeesInput(b.owed), { shouldValidate: formState.isSubmitted }))}>
              Pay All in Full
            </Button>
          )}
        </CardHeader>
        <ul>
          {bills.map((b, i) => (
            <li key={b.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-border px-4 py-3">
              <div className="min-w-0">
                <p className="font-mono text-sm font-medium">{b.supplierBillNo}</p>
                <p className="text-xs text-muted-foreground">
                  {b.number} · <span className={b.overdue ? "text-error-text" : undefined}>{b.overdue ? "was due" : "due"} {formatDate(b.dueDate)}</span>
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {formatINR(b.owed / 100)} owed{b.owed < b.total && ` of ${formatINR(b.total / 100)}`}
                </p>
              </div>
              <FormField label={`Amount for ${b.supplierBillNo} (₹)`} hideLabel className="w-40" error={errors.allocations?.[i]?.amount?.message}>
                {(p) => <Input {...p} {...register(`allocations.${i}.amount`)} inputMode="decimal" className="text-right tabular-nums" placeholder="0" />}
              </FormField>
            </li>
          ))}
        </ul>
        {(errors.allocations?.message ?? errors.allocations?.root?.message) && (
          <p role="alert" className="border-t border-border px-4 pt-3 text-sm text-destructive">
            {errors.allocations?.message ?? errors.allocations?.root?.message}
          </p>
        )}
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Payment</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-muted-foreground">Total Paid</span>
            <output className="text-lg font-semibold tabular-nums">{formatINR(total / 100)}</output>
          </div>
          <FormField label="Paid By" required error={errors.method?.message}>
            {(p) => <FormSelect {...p} control={control} name="method" options={PAYMENT_METHOD_OPTIONS.map((o) => ({ ...o }))} />}
          </FormField>
          <FormField label={reference.label} required={reference.required} error={errors.reference?.message} help={reference.help}>
            {(p) => <Input {...p} {...register("reference")} autoComplete="off" />}
          </FormField>
          <FormField label="Paid On" required error={errors.paidOn?.message}>
            {(p) => <FormDatePicker {...p} control={control} name="paidOn" fromYear={2020} />}
          </FormField>
          <FormField label="Note" error={errors.note?.message}>
            {(p) => <Input {...p} {...register("note")} />}
          </FormField>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Record Payment"}
          </Button>
          <Button variant="ghost" asChild>
            <Link href={billId ? `/supplier-bills/${billId}` : "/supplier-bills/owed"}>Cancel</Link>
          </Button>
        </CardContent>
      </Card>
    </form>
  );
}
