"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { FormDatePicker } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ReasonDialog } from "@/features/inventory/supplier-bills/reason-dialog";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { moveClaimAction, reinspectClaimAction, removeClaimAction, saveSurveyAction } from "@bms-carvolf/core/features/claims/actions";
import { CLAIM_STATUSES, claimSurveySchema, OPEN_CLAIM_STEPS, type ClaimSurveyInput, type OpenClaimStep } from "@bms-carvolf/core/features/claims/schemas";

/** Edit and Remove, in the claim's header. */
export function ClaimHeaderActions({ id, number, jobNumber, canEdit, canRemove }: { id: string; number: string; jobNumber: string; canEdit: boolean; canRemove: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  return (
    <>
      {canRemove && (
        <Button variant="ghost" onClick={() => setAsking(true)}>
          <Trash2 />
          Remove Claim
        </Button>
      )}
      {canEdit && (
        <Button variant="outline" asChild>
          <Link href={`/claims/${id}/edit`}>
            <Pencil />
            Edit
          </Link>
        </Button>
      )}
      <Presence open={asking}>
        {(open) => (
          <ReasonDialog
            open={open}
            onOpenChange={setAsking}
            title={`Remove claim ${number}?`}
            description={`${jobNumber} stays open and the customer pays for all of it. The claim's details and survey are deleted; the reason stays on the job's timeline.`}
            keep="Keep Claim"
            go="Remove Claim"
            placeholder="Customer decided to pay without insurance"
            action={(reason) => removeClaimAction(id, reason)}
            onDone={() => router.push("/claims")}
          />
        )}
      </Presence>
    </>
  );
}

/** Moves an undecided claim on or back. The next step is the main button. */
export function ClaimStepButtons({ id, status, hasEstimate }: { id: string; status: OpenClaimStep; hasEstimate: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const at = OPEN_CLAIM_STEPS.indexOf(status);
  function move(to: OpenClaimStep) {
    startTransition(async () => {
      const r = await moveClaimAction(id, to);
      if (!r.ok) return void toast.error(r.message);
      toast.success(r.message);
      router.refresh();
    });
  }
  return (
    <div className="flex flex-wrap gap-2">
      {OPEN_CLAIM_STEPS.map((to, i) =>
        i === at ? null : (
          <Button key={to} size="sm" variant={i === at + 1 ? "default" : i > at ? "outline" : "ghost"} disabled={pending || (to === "estimate_sent" && !hasEstimate)} onClick={() => move(to)}>
            {i < at ? "Back to" : "Mark"} {CLAIM_STATUSES[to].label}
          </Button>
        ),
      )}
    </div>
  );
}

/** The insurer wants another look while repairs run. Recording their next decision ends it. */
export function ReinspectButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      className="self-start"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const r = await reinspectClaimAction(id);
          if (!r.ok) return void toast.error(r.message);
          toast.success(r.message);
          router.refresh();
        })
      }
    >
      Mark Re-Inspection
    </Button>
  );
}

/** Add or change the survey, in a side sheet. */
export function SurveyButton({ id, number, defaults, recorded }: { id: string; number: string; defaults: ClaimSurveyInput; recorded: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {recorded ? "Edit Survey" : "Add Survey"}
      </Button>
      <Presence open={open}>{(o) => <SurveySheet open={o} onOpenChange={setOpen} id={id} number={number} defaults={defaults} />}</Presence>
    </>
  );
}

function SurveySheet({ open, onOpenChange, id, number, defaults }: { open: boolean; onOpenChange: (open: boolean) => void; id: string; number: string; defaults: ClaimSurveyInput }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const { control, register, handleSubmit, setError, formState } = useForm<ClaimSurveyInput>({ resolver: zodResolver(claimSurveySchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange(onOpenChange);
  const year = new Date().getFullYear();

  function submit(values: ClaimSurveyInput) {
    startTransition(async () => {
      const r = await saveSurveyAction(id, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof ClaimSurveyInput, { message: messages[0] });
        setProblem(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:480px]">
        <SheetHeader>
          <SheetTitle>Survey for {number}</SheetTitle>
          <SheetDescription>Who the insurer sends to see the car, and what they said.</SheetDescription>
        </SheetHeader>
        <form method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-5 px-4">
          <FormField label="Survey Date" error={errors.surveyOn?.message} help="The date agreed, or the date it was done.">
            {(p) => <FormDatePicker {...p} control={control} name="surveyOn" fromYear={year - 1} toYear={year + 1} />}
          </FormField>
          <FormField label="Surveyor's Name" error={errors.surveyorName?.message}>
            {(p) => <Input {...p} {...register("surveyorName")} autoComplete="off" />}
          </FormField>
          <FormField label="Surveyor's Phone" error={errors.surveyorPhone?.message}>
            {(p) => <Input {...p} {...register("surveyorPhone")} inputMode="tel" autoComplete="off" placeholder="98290 12345" />}
          </FormField>
          <FormField label="Survey Notes" error={errors.surveyNotes?.message}>
            {(p) => <Textarea {...p} {...register("surveyNotes")} rows={5} maxLength={2000} placeholder="Bumper to be replaced, boot lid repaired. Wants photos of the chassis number." />}
          </FormField>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <SheetFooter className="sticky bottom-0 -mx-4 flex-row justify-end gap-2 border-t border-border bg-card">
            <Button type="button" variant="ghost" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Survey"}
            </Button>
          </SheetFooter>
        </form>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
