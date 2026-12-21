"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, buttonVariants } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { FormField } from "@/components/forms/form-field";
import { requestPasswordReset } from "@bms-carvolf/core/features/account/password-reset-action";
import { forgotPasswordSchema, type ForgotPasswordInput } from "@bms-carvolf/core/features/account/schemas";

/**
 * Forgot Password: asks for a reset link. The answer reads the same whether or not the address has
 * an account (requestPasswordReset), so it never says which emails are registered.
 */
export function ForgotPasswordForm() {
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm<ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema, undefined, { raw: true }) as never,
    defaultValues: { email: "" },
  });
  const { register, handleSubmit, setError, reset, formState } = form;

  function submit(values: ForgotPasswordInput) {
    setFormError(null);
    startTransition(async () => {
      const r = await requestPasswordReset(values);
      if (!r.ok) {
        if (r.fieldErrors?.email) setError("email", { message: r.fieldErrors.email[0] });
        else setFormError(r.message);
        return;
      }
      // Clear the address: on a shared counter PC the next person must not find it here.
      reset({ email: "" });
      setSentTo(values.email.trim());
    });
  }

  if (sentTo) {
    return (
      <div className="flex flex-col gap-4">
        <p role="status" className="text-sm text-foreground">
          If <span className="font-medium">{sentTo}</span> has an account here, a reset link is on its way. It works once and expires in 30 minutes.
        </p>
        <p className="text-sm text-muted-foreground">No email after a few minutes? Check spam, or ask your admin to reset access.</p>
        <Link href="/login" className={buttonVariants({ variant: "outline", size: "lg" })}>
          Back to Sign In
        </Link>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
      <FormField label="Email" required error={formState.errors.email?.message} help="The email you sign in with.">
        {(p) => <Input {...p} {...register("email")} type="email" autoComplete="username" autoCapitalize="none" />}
      </FormField>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Sending…" : "Send Reset Link"}
      </Button>
      <Link href="/login" className={buttonVariants({ variant: "ghost" })}>
        Back to Sign In
      </Link>
    </form>
  );
}
