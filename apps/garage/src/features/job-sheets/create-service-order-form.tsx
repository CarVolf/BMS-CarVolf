"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { PointsInput } from "@/components/forms/points-input";
import { FormDatePicker, FormSelect } from "@/components/forms/fields";
import { productDef, type ProductKey } from "@bms-carvolf/config/products";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { SOURCE_OPTIONS, VehiclePicker, type Can } from "@/features/check-in/new-check-in";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import { ownerOf, useVisitParty, VisitParty } from "./visit-party";
import { FindVehicleStep, OpenJobWarning } from "./visit-vehicle";
import type { CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import { createServiceOrder } from "@bms-carvolf/core/features/job-sheets/actions";
import { createServiceOrderSchema, type CreateServiceOrderInput } from "@bms-carvolf/core/features/job-sheets/create-schema";

type Staff = { id: string; name: string }[];

/**
 * Create Job Card, vehicle first. Until a vehicle is chosen the page is Find Vehicle (already in
 * the garage) and the Register New Vehicle form (vehicle, then its owner). Then: the vehicle, the
 * customer (the owner unless changed) and, only when needed, how they relate to it; the visit and
 * notes. Saves the Job ID and the Job Card (and an owner change, if any) and opens the Job Card,
 * where services, parts, charges and inspection points are added.
 */
export function CreateServiceOrderForm({
  staff,
  prefill,
  defaultAdvisorId,
  lines,
  can,
  master,
  locations,
}: {
  staff: Staff;
  prefill: CheckInVehicleOption | null;
  defaultAdvisorId: string | null;
  /** Lines a job at this branch can be for; the picker shows only when there is a choice. */
  lines: ProductKey[];
  can: Can & { changeOwner: boolean };
  /** For Register New Vehicle; null without the Vehicles create right. */
  master: VehicleMasterOptions | null;
  locations: LocationOptions | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<CheckInVehicleOption | null>(prefill);
  const [openJob, setOpenJob] = useState<string | null>(prefill?.openJob?.jobNumber ?? null);
  // Steps 2 and 3: the customer for this visit and how they relate to the vehicle.
  const who = useVisitParty(prefill);
  const form = useForm<CreateServiceOrderInput>({
    resolver: zodResolver(createServiceOrderSchema, undefined, { raw: true }) as never,
    defaultValues: {
      productKey: lines[0],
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
      engineerStaffId: "",
      expectedDate: "",
      allowSecondOpenJob: false,
      services: [],
      parts: [],
      charges: [],
      discountMode: "amount",
      discountValue: "",
      withGst: true,
      notes: "",
    },
  });
  const { register, handleSubmit, control, setValue, setError, formState } = form;
  const errors = formState.errors;
  const [registerDirty, setRegisterDirty] = useState(false);
  const unsaved = useUnsavedChanges((formState.isDirty || registerDirty) && !pending);
  const staffOptions = [{ value: "", label: "Not assigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))];

  function pick(v: CheckInVehicleOption | null) {
    setPicked(v);
    setValue("expectedOwnerId", v?.customerId ?? "");
    who.chooseCustomer(v ? ownerOf(v) : null, v);
    setOpenJob(v?.openJob?.jobNumber ?? null);
    setValue("vehicleId", v?.id ?? "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("allowSecondOpenJob", false);
    // Start from the last saved km; the advisor corrects it to what the meter shows now.
    setValue("odometerIn", v?.lastOdometerKm != null ? String(v.lastOdometerKm) : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
  }

  function submit(raw: CreateServiceOrderInput) {
    const values = who.withParty(raw, picked);
    if (!values) {
      toast.error("Finish the customer and ownership steps.");
      return;
    }
    startTransition(async () => {
      const r = await createServiceOrder(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      if ("openJob" in r.data) {
        setOpenJob(r.data.openJob.jobNumber);
        toast.error(`This vehicle already has an open job, ${r.data.openJob.jobNumber}. Confirm below to start another.`);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/job-sheets/${r.data.id}`);
    });
  }

  if (!picked) {
    return (
      <div className="flex flex-col gap-4">
        <FindVehicleStep
          formId="job-card-register-vehicle"
          onPick={pick}
          error={errors.vehicleId?.message}
          master={master}
          locations={locations}
          canCreateCustomer={can.createCustomer}
          onDirtyChange={setRegisterDirty}
          cancelHref="/job-sheets"
        />
        {unsaved.dialog}
      </div>
    );
  }

  return (
    <>
      <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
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
                  render={({ field }) => <OpenJobWarning registrationNo={picked.registrationNo} jobNumber={openJob} confirmed={Boolean(field.value)} onConfirmed={field.onChange} />}
                />
              )}
              <VisitParty
                vehicle={picked}
                state={who}
                can={can}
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
              {lines.length > 1 && (
                <FormField label="Product Line" required error={errors.productKey?.message}>
                  {(p) => <FormSelect {...p} control={control} name="productKey" options={lines.map((k) => ({ value: k, label: productDef(k).label }))} />}
                </FormField>
              )}
              <div className="grid gap-5 sm:grid-cols-2">
                <FormField label="Odometer (km)" required error={errors.odometerIn?.message} help={picked?.lastOdometerKm != null ? `Last saved: ${picked.lastOdometerKm.toLocaleString("en-IN")} km` : undefined}>
                  {(p) => <Input {...p} {...register("odometerIn")} inputMode="numeric" autoComplete="off" placeholder="45210" className="tabular-nums" />}
                </FormField>
                <FormField label="Source" required error={errors.source?.message}>
                  {(p) => <FormSelect {...p} control={control} name="source" options={SOURCE_OPTIONS} />}
                </FormField>
              </div>
              <FormField label="Work Requested" error={errors.complaint?.message} help="Optional. One point per line, in the customer's words. Press Enter for the next point.">
                {(p) => (
                  <Controller
                    control={control}
                    name="complaint"
                    render={({ field }) => (
                      <PointsInput {...p} label="Work requested point" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} placeholder="Periodic service at 45,000 km" />
                    )}
                  />
                )}
              </FormField>
              <div className="grid gap-5 sm:grid-cols-3">
                <FormField label="Service Advisor" error={errors.advisorStaffId?.message}>
                  {(p) => <FormSelect {...p} control={control} name="advisorStaffId" options={staffOptions} />}
                </FormField>
                <FormField label="Assigned Engineer" error={errors.engineerStaffId?.message}>
                  {(p) => <FormSelect {...p} control={control} name="engineerStaffId" options={staffOptions} />}
                </FormField>
                <FormField label="Expected Delivery" error={errors.expectedDate?.message}>
                  {(p) => <FormDatePicker {...p} control={control} name="expectedDate" fromYear={new Date().getFullYear()} />}
                </FormField>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <FormField label="Notes" error={errors.notes?.message} help="Instructions for the workshop. Shown on the Job Card.">
                {(p) => <Textarea {...p} {...register("notes")} rows={3} placeholder="Customer will collect after 6 pm. Keep the old brake pads." />}
              </FormField>
            </CardContent>
          </Card>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-xs text-muted-foreground">Add services, parts, charges and inspection points on the Job Card once it&apos;s created.</p>
          <Button variant="ghost" asChild><Link href="/job-sheets">Cancel</Link></Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Creating…" : "Create Job Card"}
          </Button>
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
