"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm, type Control, type FieldErrors, type UseFormRegister } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FormField } from "@/components/forms/form-field";
import { FormSelect } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { SOURCE_OPTIONS, VehiclePicker } from "@/features/check-in/new-check-in";
import { ownerOf, useVisitParty, VisitParty } from "@/features/job-sheets/visit-party";
import { FindVehicleStep, OpenJobWarning } from "@/features/job-sheets/visit-vehicle";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import type { CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import { claimStartAction, newClaimAction } from "@bms-carvolf/core/features/claims/actions";
import type { ClaimFormOptions, ClaimStart } from "@bms-carvolf/core/features/claims/queries";
import { BLANK_CLAIM, newClaimSchema, type ClaimDetailsInput, type NewClaimFormInput } from "@bms-carvolf/core/features/claims/schemas";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import { ClaimFields } from "./claim-fields";

type Can = { createCustomer: boolean; createVehicle: boolean; changeOwner: boolean; findCustomers: boolean };

const NOTHING: ClaimStart = { policyNo: "", insurerId: "", addTo: null };

/**
 * New Claim: the vehicle and customer steps of Create Job Card, the visit, then the insurance. It opens
 * a Body Shop visit waiting for its estimate; no job card opens until the estimate is approved.
 */
export function NewClaimForm({
  staff,
  prefill,
  start,
  defaultAdvisorId,
  options,
  master,
  locations,
  can,
}: {
  staff: { id: string; name: string }[];
  prefill: CheckInVehicleOption | null;
  /** What is known about the prefilled vehicle's policy. */
  start: ClaimStart | null;
  defaultAdvisorId: string | null;
  options: ClaimFormOptions;
  master: VehicleMasterOptions | null;
  locations: LocationOptions | null;
  can: Can;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [, startLookup] = useTransition();
  const [picked, setPicked] = useState<CheckInVehicleOption | null>(prefill);
  const [openJob, setOpenJob] = useState<string | null>(prefill?.openJob?.jobNumber ?? null);
  const [addTo, setAddTo] = useState<ClaimStart["addTo"]>(start?.addTo ?? null);
  const [registerDirty, setRegisterDirty] = useState(false);
  const who = useVisitParty(prefill);
  // What was filled in from the vehicle: a lookup that comes back late never replaces what someone typed.
  const filled = useRef<ClaimStart>(start ?? NOTHING);
  const latest = useRef(prefill?.id ?? "");
  const form = useForm<NewClaimFormInput>({
    resolver: zodResolver(newClaimSchema, undefined, { raw: true }) as never,
    defaultValues: {
      ...BLANK_CLAIM,
      policyNo: start?.policyNo ?? "",
      insurerId: start?.insurerId ?? "",
      vehicleId: prefill?.id ?? "",
      expectedOwnerId: prefill?.customerId ?? "",
      partyCustomerId: "",
      broughtByName: "",
      broughtByPhone: "",
      broughtByRelation: "",
      broughtByAuthorized: false,
      odometerIn: prefill?.lastOdometerKm != null ? String(prefill.lastOdometerKm) : "",
      source: "walk_in",
      complaint: "",
      advisorStaffId: defaultAdvisorId && staff.some((s) => s.id === defaultAdvisorId) ? defaultAdvisorId : "",
      allowSecondOpenJob: false,
    },
  });
  const { register, handleSubmit, control, setValue, getValues, setError, formState } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges((formState.isDirty || registerDirty) && !pending);

  function fillPolicy(next: ClaimStart) {
    for (const name of ["policyNo", "insurerId"] as const) {
      const now = getValues(name) ?? "";
      if (now === "" || now === filled.current[name]) setValue(name, next[name], { shouldValidate: formState.isSubmitted });
    }
    filled.current = next;
    setAddTo(next.addTo);
  }

  function pick(v: CheckInVehicleOption | null) {
    setPicked(v);
    who.chooseCustomer(v ? ownerOf(v) : null, v);
    setOpenJob(v?.openJob?.jobNumber ?? null);
    setValue("expectedOwnerId", v?.customerId ?? "");
    setValue("vehicleId", v?.id ?? "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("allowSecondOpenJob", false);
    // Start from the last saved km; the advisor corrects it to what the meter shows now.
    setValue("odometerIn", v?.lastOdometerKm != null ? String(v.lastOdometerKm) : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    latest.current = v?.id ?? "";
    // Another car, another policy: nothing entered for the last one may end up on this one's claim.
    for (const name of ["policyNo", "insurerId", "insurerClaimNo"] as const) setValue(name, "", { shouldValidate: formState.isSubmitted });
    filled.current = NOTHING;
    setAddTo(null);
    if (!v) return;
    startLookup(async () => {
      const r = await claimStartAction(v.id);
      // They may have picked another vehicle while this loaded.
      if (r.ok && latest.current === v.id) fillPolicy(r.data);
    });
  }

  function submit(raw: NewClaimFormInput) {
    const values = who.withParty(raw, picked);
    if (!values) {
      toast.error("Finish the customer and ownership steps.");
      return;
    }
    startTransition(async () => {
      const r = await newClaimAction(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      if ("openJob" in r.data) {
        setOpenJob(r.data.openJob.jobNumber);
        toast.error(`This vehicle already has an open job, ${r.data.openJob.jobNumber}. Confirm above to start another.`);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/claims/${r.data.id}`);
    });
  }

  if (!picked) {
    return (
      <div className="flex flex-col gap-4">
        <FindVehicleStep
          formId="new-claim-register-vehicle"
          onPick={pick}
          error={errors.vehicleId?.message}
          master={master}
          locations={locations}
          canCreateCustomer={can.createCustomer}
          onDirtyChange={setRegisterDirty}
          cancelHref="/claims"
        />
        {unsaved.dialog}
      </div>
    );
  }

  return (
    <>
      <form method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Vehicle</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <VehiclePicker value={picked} onChange={pick} can={can} vehicleFirst error={errors.vehicleId?.message} />
            {openJob && (
              <Controller
                control={control}
                name="allowSecondOpenJob"
                render={({ field }) => (
                  <OpenJobWarning registrationNo={picked.registrationNo} jobNumber={openJob} confirmed={Boolean(field.value)} onConfirmed={field.onChange}>
                    {addTo && (
                      <p>
                        Body Shop job <span className="font-mono">{addTo.jobNumber}</span> has no claim yet.{" "}
                        <Link href={`/claims/new?job=${addTo.jobId}`} className="font-medium underline">
                          Add the claim to {addTo.jobNumber}
                        </Link>
                      </p>
                    )}
                  </OpenJobWarning>
                )}
              />
            )}
            <VisitParty
              vehicle={picked}
              state={who}
              can={can}
              ownerOnly={!can.findCustomers}
              fieldErrors={{
                party: errors.party?.message ?? errors.partyCustomerId?.message,
                name: errors.broughtByName?.message,
                phone: errors.broughtByPhone?.message,
                relation: errors.broughtByRelation?.message,
              }}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Visit</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <FormField label="Complaint" required error={errors.complaint?.message} help="What happened and what is damaged, in the customer's words.">
              {(p) => <Textarea {...p} {...register("complaint")} rows={3} maxLength={1000} placeholder="Hit from behind at a signal. Rear bumper cracked, boot doesn't close." />}
            </FormField>
            <div className="grid gap-5 sm:grid-cols-3">
              <FormField label="Odometer (km)" required error={errors.odometerIn?.message} help={picked.lastOdometerKm != null ? `Last saved: ${picked.lastOdometerKm.toLocaleString("en-IN")} km` : undefined}>
                {(p) => <Input {...p} {...register("odometerIn")} inputMode="numeric" autoComplete="off" placeholder="45210" className="tabular-nums" />}
              </FormField>
              <FormField label="Source" required error={errors.source?.message}>
                {(p) => <FormSelect {...p} control={control} name="source" options={SOURCE_OPTIONS} />}
              </FormField>
              <FormField label="Service Advisor" error={errors.advisorStaffId?.message}>
                {(p) => <FormSelect {...p} control={control} name="advisorStaffId" options={[{ value: "", label: "Not assigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))]} />}
              </FormField>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Insurance</CardTitle>
          </CardHeader>
          <CardContent>
            {/* The claim's fields are a subset of this form's, by the same names. */}
            <ClaimFields
              control={control as unknown as Control<ClaimDetailsInput>}
              register={register as unknown as UseFormRegister<ClaimDetailsInput>}
              errors={errors as FieldErrors<ClaimDetailsInput>}
              options={options}
            />
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-xs text-muted-foreground">Next: make the estimate. The job card opens when the customer approves it; on a cashless claim, the insurer decides first.</p>
          <Button variant="ghost" asChild>
            <Link href="/claims">Cancel</Link>
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Opening…" : "Open Claim"}
          </Button>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
