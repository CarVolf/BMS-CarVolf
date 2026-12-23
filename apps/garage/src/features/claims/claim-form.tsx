"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { addClaimAction, updateClaimAction } from "@bms-carvolf/core/features/claims/actions";
import type { ClaimFormOptions } from "@bms-carvolf/core/features/claims/queries";
import { claimDetailsSchema, type ClaimDetailsInput } from "@bms-carvolf/core/features/claims/schemas";
import { ClaimFields } from "./claim-fields";

/** The claim's details on their own: for a body job that has no claim (`jobId`), or to edit one (`claimId`). */
export function ClaimForm({
  options,
  defaults,
  billed,
  decided,
  cancelHref,
  ...target
}: { options: ClaimFormOptions; defaults: ClaimDetailsInput; billed?: boolean; decided?: boolean; cancelHref: string } & ({ jobId: string; claimId?: never } | { claimId: string; jobId?: never })) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { control, register, handleSubmit, setError, formState } = useForm<ClaimDetailsInput>({ resolver: zodResolver(claimDetailsSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);

  function submit(values: ClaimDetailsInput) {
    startTransition(async () => {
      const r = target.jobId ? await addClaimAction(target.jobId, values) : await updateClaimAction(target.claimId!, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof ClaimDetailsInput, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/claims/${"id" in r.data ? r.data.id : target.claimId}`);
    });
  }

  return (
    <>
      <form method="post" noValidate onSubmit={handleSubmit(submit)} className="flex max-w-3xl flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Insurance</CardTitle>
          </CardHeader>
          <CardContent>
            <ClaimFields control={control} register={register} errors={formState.errors} options={options} billed={billed} decided={decided} />
          </CardContent>
        </Card>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" asChild>
            <Link href={cancelHref}>Cancel</Link>
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : target.jobId ? "Add Claim" : "Save Claim"}
          </Button>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
