"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { FormField } from "@/components/forms/form-field";
import { signOut } from "@bms-carvolf/core/lib/auth-client";
import { changeTemporaryPassword } from "@bms-carvolf/core/features/account/change-password-action";
import { changePasswordSchema, type ChangePasswordInput } from "@bms-carvolf/core/features/account/schemas";

const EMPTY: ChangePasswordInput = { current: "", password: "", confirm: "" };

export function ChangePasswordForm() {
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<ChangePasswordInput>({ resolver: zodResolver(changePasswordSchema, undefined, { raw: true }) as never, defaultValues: EMPTY });
  const { register, handleSubmit, setError, formState } = form;
  const errors = formState.errors;

  function submit(values: ChangePasswordInput) {
    setFormError(null);
    startTransition(async () => {
      // On success the action redirects to the person's home and never returns.
      const r = await changeTemporaryPassword(values);
      if (r && !r.ok) {
        const fields = Object.entries(r.fieldErrors ?? {});
        for (const [field, messages] of fields) setError(field as keyof ChangePasswordInput, { message: messages[0] });
        if (!fields.length) setFormError(r.message);
      }
    });
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
      <FormField label="Temporary Password" required error={errors.current?.message}>
        {(p) => <Input {...p} {...register("current")} type="password" autoComplete="current-password" />}
      </FormField>
      <FormField label="New Password" required error={errors.password?.message} help="At least 8 characters. Only you will know it.">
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
        {pending ? "Saving…" : "Save Password"}
      </Button>
    </form>
  );
}

/**
 * For someone who signed in on another person's behalf, or with the wrong account. Ends the
 * session first, so /login doesn't send a signed-in person straight back where they came from.
 */
export function SignOutLink({ variant = "ghost", children = "Sign Out" }: { variant?: "default" | "ghost" | "outline"; children?: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={variant}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          // A visitor whose session already ended has nothing to sign out of; carry on to /login.
          await signOut().catch(() => undefined);
          router.replace("/login");
          router.refresh();
        })
      }
    >
      {children}
    </Button>
  );
}
