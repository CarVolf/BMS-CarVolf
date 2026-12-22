"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { buyServiceHistory } from "@bms-carvolf/core/features/platform/payments/public-actions";
import { historyBuyerSchema, type HistoryBuyerInput } from "@bms-carvolf/core/features/platform/payments/schemas";

/** Public vehicle page → Buy Full History: opens the buyer's own payment page. */
export function BuyHistoryForm({ qrToken }: { qrToken: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const form = useForm<HistoryBuyerInput>({ resolver: zodResolver(historyBuyerSchema, undefined, { raw: true }) as never, defaultValues: { name: "", phone: "" } });
  const e = form.formState.errors;
  return (
    <form
      method="post"
      noValidate
      className="mt-4 flex flex-col gap-4"
      onSubmit={form.handleSubmit((v) =>
        start(async () => {
          const r = await buyServiceHistory(qrToken, v);
          if (!r.ok) {
            if (r.fieldErrors) for (const [field, messages] of Object.entries(r.fieldErrors)) form.setError(field as keyof HistoryBuyerInput, { message: messages[0] });
            else form.setError("root", { message: r.message });
            return;
          }
          router.push(`/pay/${r.data.token}`);
        }),
      )}
    >
      <FormField label="Your Name" required error={e.name?.message}>
        {(p) => <Input {...p} {...form.register("name")} autoComplete="name" />}
      </FormField>
      <FormField label="Mobile Number" required error={e.phone?.message} help="CarVolf calls it only if there is a problem with your payment.">
        {(p) => <Input {...p} {...form.register("phone")} type="tel" inputMode="tel" autoComplete="tel" />}
      </FormField>
      {e.root?.message && (
        <p role="alert" className="text-sm text-destructive">
          {e.root.message}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Opening…" : "Buy Full History"}
      </Button>
    </form>
  );
}
