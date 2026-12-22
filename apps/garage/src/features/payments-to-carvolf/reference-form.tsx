"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { submitPaymentReference } from "@bms-carvolf/core/features/platform/payments/public-actions";
import { PAYMENT_METHOD_LABELS, referenceSchema, type PlatformPaymentMethod, type ReferenceInput } from "@bms-carvolf/core/features/platform/payments/schemas";

/** The payer has sent the money and enters the reference number, so CarVolf can find it. */
export function ReferenceForm({ token, methods }: { token: string; methods: PlatformPaymentMethod[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const form = useForm<ReferenceInput>({ resolver: zodResolver(referenceSchema, undefined, { raw: true }) as never, defaultValues: { method: methods[0], reference: "" } });
  const method = useWatch({ control: form.control, name: "method" });
  const e = form.formState.errors;
  return (
    <form
      method="post"
      noValidate
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
      onSubmit={form.handleSubmit((v) =>
        start(async () => {
          const r = await submitPaymentReference(token, v);
          if (!r.ok) {
            if (r.fieldErrors) for (const [field, messages] of Object.entries(r.fieldErrors)) form.setError(field as keyof ReferenceInput, { message: messages[0] });
            else form.setError("root", { message: r.message });
            return;
          }
          router.refresh();
        }),
      )}
    >
      <div>
        <h2 className="text-sm font-medium">After You Pay</h2>
        <p className="mt-1 text-sm text-muted-foreground">Enter the reference number of your transfer. CarVolf uses it to find your payment.</p>
      </div>
      {methods.length > 1 && (
        <FormField label="Paid By" required error={e.method?.message}>
          {(p) => <FormSelect {...p} control={form.control} name="method" options={methods.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />}
        </FormField>
      )}
      <FormField
        label="Reference Number (UTR)"
        required
        error={e.reference?.message}
        help={method === "bank" ? "On the transfer receipt from your bank." : "12 digits, in the payment's details in your UPI app."}
      >
        {(p) => <Input {...p} {...form.register("reference")} className="font-mono" inputMode={method === "bank" ? "text" : "numeric"} autoComplete="off" maxLength={40} />}
      </FormField>
      {e.root?.message && (
        <p role="alert" className="text-sm text-destructive">
          {e.root.message}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Sending…" : "Send Reference Number"}
      </Button>
    </form>
  );
}
