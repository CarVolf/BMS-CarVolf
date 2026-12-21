"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { FormField } from "@/components/forms/form-field";
import { resetPasswordFromLink } from "@bms-carvolf/core/features/account/password-reset-action";
import { setPasswordSchema, type SetPasswordInput } from "@bms-carvolf/core/features/staff/schemas";

/** The page behind an emailed reset link: a new password, twice. */
export function ResetPasswordForm({ uid, token }: { uid: string; token: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<SetPasswordInput>({
    resolver: zodResolver(setPasswordSchema, undefined, { raw: true }) as never,
    defaultValues: { uid, token, password: "", confirm: "" },
  });
  const { register, handleSubmit, setError, reset, formState } = form;
  const errors = formState.errors;

  function submit(values: SetPasswordInput) {
    setFormError(null);
    startTransition(async () => {
      const r = await resetPasswordFromLink(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof SetPasswordInput, { message: messages[0] });
        if (!r.fieldErrors?.password && !r.fieldErrors?.confirm) setFormError(r.message);
        return;
      }
      // Clear the new password before leaving: Next keeps visited pages alive in the background.
      reset({ uid: "", token: "", password: "", confirm: "" });
      router.replace("/login");
    });
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
      <FormField label="New Password" required error={errors.password?.message} help="At least 8 characters.">
        {(p) => <Input {...p} {...register("password")} type="password" autoComplete="new-password" />}
      </FormField>
      <FormField label="Confirm Password" required error={errors.confirm?.message}>
        {(p) => <Input {...p} {...register("confirm")} type="password" autoComplete="new-password" />}
      </FormField>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Saving…" : "Set New Password"}
      </Button>
    </form>
  );
}
