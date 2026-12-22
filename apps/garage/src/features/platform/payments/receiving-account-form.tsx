"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { saveReceivingAccount } from "@bms-carvolf/core/features/platform/payments/actions";
import { receivingAccountSchema, type ReceivingAccountInput } from "@bms-carvolf/core/features/platform/payments/schemas";

/** Settings → Receiving Account: the UPI ID and bank account CarVolf is paid into. */
export function ReceivingAccountForm({ defaults }: { defaults: ReceivingAccountInput }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const form = useForm<ReceivingAccountInput>({ resolver: zodResolver(receivingAccountSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const unsaved = useUnsavedChanges(form.formState.isDirty && !pending);
  const e = form.formState.errors;
  return (
    <Card>
      <CardHeader>
        <CardTitle>UPI and Bank Details</CardTitle>
        <CardDescription>Everyone who pays CarVolf sees these. Fill in UPI, a bank account or both. Clear every field to stop taking payments.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={form.handleSubmit((v) =>
            start(async () => {
              const r = await saveReceivingAccount(v);
              if (!r.ok) {
                for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) form.setError(field as keyof ReceivingAccountInput, { message: messages[0] });
                toast.error(r.message);
                return;
              }
              toast.success(r.message);
              form.reset(v);
              router.refresh();
            }),
          )}
        >
          <FormField label="Account Holder Name" error={e.payeeName?.message} help="Exactly as on the bank account. UPI apps show it to the payer.">
            {(p) => <Input {...p} {...form.register("payeeName")} autoComplete="off" />}
          </FormField>
          <FormField label="UPI ID" error={e.upiId?.message}>
            {(p) => <Input {...p} {...form.register("upiId")} className="font-mono" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="carvolf@hdfcbank" />}
          </FormField>
          <FormField label="Bank Name" error={e.bankName?.message}>
            {(p) => <Input {...p} {...form.register("bankName")} autoComplete="off" placeholder="HDFC Bank" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Account Number" error={e.accountNumber?.message}>
              {(p) => <Input {...p} {...form.register("accountNumber")} className="font-mono" inputMode="numeric" autoComplete="off" />}
            </FormField>
            <FormField label="IFSC" error={e.ifsc?.message}>
              {(p) => <Input {...p} {...form.register("ifsc")} className="font-mono uppercase" maxLength={11} autoComplete="off" placeholder="HDFC0001234" />}
            </FormField>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={pending || !form.formState.isDirty}>
              {pending ? "Saving…" : "Save Receiving Account"}
            </Button>
          </div>
          {unsaved.dialog}
        </form>
      </CardContent>
    </Card>
  );
}
