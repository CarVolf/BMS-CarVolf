"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { LoadOnOpen } from "@/components/forms/load-on-open";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { FindVehicle, useVisit, VehicleCard, VisitCard, visitDefaults, type VisitForm, type VisitProps } from "@/features/job-sheets/visit-form";
import { createEstimateForVehicle, estimateIsInterState, loadEstimateOptions } from "@bms-carvolf/core/features/estimates/actions";
import { createEstimateSchema, type CreateEstimateInput } from "@bms-carvolf/core/features/estimates/create-schema";
import { LineCards, SummaryFields, type LinesForm } from "./lines-editor";

/**
 * Create Estimate, vehicle first like Create Job Card: find or register the vehicle, its customer
 * and the visit, then the services, parts and charges to quote. Saves the Job ID and the estimate
 * together; the visit waits at Estimate until the customer decides.
 */
export function CreateEstimateForm({ canSend, validityDays, ...props }: VisitProps & { canSend: boolean; validityDays: number }) {
  const { staff, lines, prefill, can, master, locations } = props;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<CreateEstimateInput>({
    resolver: zodResolver(createEstimateSchema, undefined, { raw: true }) as never,
    defaultValues: { ...visitDefaults(props), services: [], parts: [], charges: [], discountMode: "amount", discountValue: "", withGst: true, notes: "", intent: "draft" },
  });
  const { register, handleSubmit, setError, formState } = form;
  const errors = formState.errors;
  const visitForm = form as unknown as VisitForm;
  const linesForm = form as unknown as LinesForm;
  const visit = useVisit(visitForm, prefill);
  const [openJobId, setOpenJobId] = useState<string | null>(prefill?.openJob?.id ?? null);
  const [registerDirty, setRegisterDirty] = useState(false);
  const unsaved = useUnsavedChanges((formState.isDirty || registerDirty) && !pending);

  // CGST and SGST, or IGST, follow the customer who will be billed.
  const billedId = visit.billedCustomerId;
  const [interState, setInterState] = useState(false);
  useEffect(() => {
    if (!billedId) return;
    let current = true;
    estimateIsInterState(billedId)
      .then((r) => current && setInterState(r.ok && r.data))
      .catch(() => undefined); // The save works it out again; only the preview is affected.
    return () => {
      current = false;
    };
  }, [billedId]);

  function submit(raw: CreateEstimateInput, intent: "draft" | "send") {
    const values = visit.withParty(raw);
    if (!values) {
      toast.error("Finish the customer and ownership steps.");
      return;
    }
    startTransition(async () => {
      const r = await createEstimateForVehicle({ ...values, intent });
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      if ("openJob" in r.data) {
        visit.setOpenJob(r.data.openJob.jobNumber);
        setOpenJobId(r.data.openJob.id);
        toast.error(`This vehicle already has an open job, ${r.data.openJob.jobNumber}. Open its estimate, or confirm a second job.`);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/estimates/${r.data.id}`);
    });
  }

  if (!visit.picked) {
    return (
      <div className="flex flex-col gap-4">
        <FindVehicle
          visit={visit}
          error={errors.vehicleId?.message}
          master={master}
          locations={locations}
          can={can}
          onDirtyChange={setRegisterDirty}
          footer={(saving) => (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" asChild><Link href="/estimates">Cancel</Link></Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Registering…" : "Register Vehicle"}
              </Button>
            </div>
          )}
        />
        {unsaved.dialog}
      </div>
    );
  }

  /** To the open job's estimate (or its builder). Asks first only if there is work to lose, not just a vehicle. */
  async function openExisting(jobId: string) {
    const v = form.getValues();
    const typed = Boolean(v.complaint || v.notes || v.services.length || v.parts.length || v.charges.length);
    if (typed && !(await unsaved.confirmDiscard())) return;
    unsaved.markSaved();
    router.push(`/estimates/new?job=${jobId}`);
  }

  const vehicleId = visit.picked.id;
  const openVisitId = visit.picked.openJob?.id ?? openJobId;
  return (
    <>
      <form method="post" onSubmit={handleSubmit((v) => submit(v, "draft"))} className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]" noValidate>
        <div className="flex min-w-0 flex-col gap-4">
          <VehicleCard
            visit={visit}
            form={visitForm}
            can={can}
            openJobAction={
              openVisitId && (
                <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => void openExisting(openVisitId)}>
                  Open Estimate for {visit.openJob}
                </Button>
              )
            }
          />
          <VisitCard visit={visit} form={visitForm} staff={staff} lines={lines} />
          {/* Keyed by vehicle: another car means other parts fit. */}
          <LoadOnOpen key={vehicleId} load={() => loadEstimateOptions(vehicleId)} label="Loading services and parts">
            {(options) => (
              <LineCards
                autoAddParts
                form={linesForm}
                options={options}
                partsHint="Parts picked from inventory are reserved by the Job Card; a typed name is an outside part, billed but not taken from stock."
              />
            )}
          </LoadOnOpen>
          <Card>
            <CardContent>
              <FormField label="Notes" error={errors.notes?.message} help="Printed on the estimate.">
                {(p) => <Textarea {...p} {...register("notes")} rows={3} placeholder="Rear brake drums need checking at the next service." />}
              </FormField>
            </CardContent>
          </Card>
        </div>

        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <SummaryFields form={linesForm} interState={interState} />
              <div className="flex flex-col gap-2">
                {canSend && (
                  <Button type="button" disabled={pending} onClick={handleSubmit((v) => submit(v, "send"))}>
                    Save &amp; Send
                  </Button>
                )}
                <Button type="submit" variant="outline" disabled={pending}>
                  {pending ? "Saving…" : "Save as Draft"}
                </Button>
                <Button variant="ghost" asChild><Link href="/estimates">Cancel</Link></Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Saving opens a Job ID for this visit. {canSend && `Sending starts the estimate's ${validityDays}-day validity. `}The Job Card opens when the customer approves.
              </p>
            </CardContent>
          </Card>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
