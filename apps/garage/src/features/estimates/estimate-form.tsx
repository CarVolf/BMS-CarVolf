"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { saveEstimate } from "@bms-carvolf/core/features/estimates/actions";
import { LineCards, SummaryFields, type LinesForm } from "./lines-editor";
import { estimateSchema, type EstimateInput } from "@bms-carvolf/core/features/estimates/schemas";
import type { EstimateFormOptions } from "@bms-carvolf/core/features/estimates/queries";

export function EstimateForm({
  jobId,
  estimateId,
  defaults,
  options,
  interState,
  canSend,
  validityDays,
  cancelHref,
  body = false,
}: {
  jobId: string;
  /** Editing an existing estimate when set (a draft in place, otherwise a new version). */
  estimateId?: string;
  defaults: EstimateInput;
  options: EstimateFormOptions;
  interState: boolean;
  canSend: boolean;
  validityDays: number;
  cancelHref: string;
  /** The job is for Body Shop: lines carry a panel and the work done. */
  body?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<EstimateInput>({
    resolver: zodResolver(estimateSchema, undefined, { raw: true }) as never,
    defaultValues: defaults,
  });
  const { register, handleSubmit, setError, formState } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const lines = form as unknown as LinesForm;

  function submit(v: EstimateInput, intent: "draft" | "send") {
    startTransition(async () => {
      const result = await saveEstimate(estimateId ? { estimateId } : { jobId }, { ...v, intent });
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      unsaved.markSaved();
      router.push(`/estimates/${result.data.id}`);
    });
  }

  return (
    <>
      <form method="post" onSubmit={handleSubmit((v) => submit(v, "draft"))} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]" noValidate>
        <div className="flex min-w-0 flex-col gap-4">
          <LineCards
            form={lines}
            options={options}
            body={body}
            keep={{ services: defaults.services.map((d) => d.garageServiceId).filter(Boolean), parts: defaults.parts.map((d) => d.partId).filter(Boolean) }}
            partsHint="Parts picked from inventory are reserved by the Job Card; a typed name is an outside part, billed but not taken from stock."
          />
          <Card>
            <CardContent>
              <FormField label="Notes" error={errors.notes?.message} help="Printed on the estimate.">
                {(p) => <Textarea {...p} {...register("notes")} rows={3} placeholder="Rear brake drums need checking at the next service." />}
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
              <SummaryFields form={lines} interState={interState} />
              <div className="flex flex-col gap-2">
                {canSend && (
                  <Button type="button" disabled={pending} onClick={handleSubmit((v) => submit(v, "send"))}>
                    Save &amp; Send
                  </Button>
                )}
                <Button type="submit" variant="outline" disabled={pending}>
                  {pending ? "Saving…" : "Save as Draft"}
                </Button>
                <Button variant="ghost" asChild><Link href={cancelHref}>Cancel</Link></Button>
              </div>
              {canSend && (
                <p className="text-xs text-muted-foreground">
                  Sending marks the estimate as sent and starts its {validityDays}-day validity. Messages to customers aren&apos;t available yet; print it or save it as a PDF.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
