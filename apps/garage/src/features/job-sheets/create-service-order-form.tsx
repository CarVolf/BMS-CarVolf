"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent } from "@bms-carvolf/ui/card";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { FormDatePicker, FormSelect } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { createServiceOrder } from "@bms-carvolf/core/features/job-sheets/actions";
import { createServiceOrderSchema, type CreateServiceOrderInput } from "@bms-carvolf/core/features/job-sheets/create-schema";
import type { Arrival } from "@bms-carvolf/core/features/appointments/queries";
import { ArrivalNote } from "@/features/appointments/arrival-note";
import { FindVehicle, staffSelectOptions, useVisit, VehicleCard, VisitCard, visitDefaults, type VisitForm, type VisitProps } from "./visit-form";

/**
 * Create Job Card, vehicle first. Until a vehicle is chosen the page is Find Vehicle (already in
 * the garage) and the Register New Vehicle form (vehicle, then its owner). Then: the vehicle, the
 * customer (the owner unless changed) and, only when needed, how they relate to it; the visit and
 * notes. Saves the Job ID and the Job Card (and an owner change, if any) and opens the Job Card,
 * where services, parts, charges and inspection points are added.
 */
export function CreateServiceOrderForm({ arrival = null, ...props }: VisitProps & { arrival?: Arrival | null }) {
  const { staff, lines, prefill, can, master, locations } = props;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<CreateServiceOrderInput>({
    resolver: zodResolver(createServiceOrderSchema, undefined, { raw: true }) as never,
    defaultValues: {
      ...visitDefaults(props),
      ...(arrival && { source: "appointment" as const, complaint: arrival.work, appointmentId: arrival.id }),
      engineerStaffId: "",
      expectedDate: "",
      services: [],
      parts: [],
      charges: [],
      discountMode: "amount",
      discountValue: "",
      withGst: true,
      notes: "",
    },
  });
  const { register, handleSubmit, control, setError, formState } = form;
  const errors = formState.errors;
  const visitForm = form as unknown as VisitForm;
  const visit = useVisit(visitForm, prefill);
  const [registerDirty, setRegisterDirty] = useState(false);
  const unsaved = useUnsavedChanges((formState.isDirty || registerDirty) && !pending);

  function submit(raw: CreateServiceOrderInput) {
    const values = visit.withParty(raw);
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
        visit.setOpenJob(r.data.openJob.jobNumber);
        toast.error(`This vehicle already has an open job, ${r.data.openJob.jobNumber}. Confirm below to start another.`);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/job-sheets/${r.data.id}`);
    });
  }

  if (!visit.picked) {
    return (
      <div className="flex flex-col gap-4">
        {arrival && <ArrivalNote arrival={arrival} />}
        <FindVehicle
          starter={arrival}
          visit={visit}
          error={errors.vehicleId?.message}
          master={master}
          locations={locations}
          can={can}
          onDirtyChange={setRegisterDirty}
          footer={(saving) => (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" asChild><Link href="/job-sheets">Cancel</Link></Button>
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

  return (
    <>
      <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
        {arrival && <ArrivalNote arrival={arrival} />}
        <VehicleCard visit={visit} form={visitForm} can={can} />
        <VisitCard visit={visit} form={visitForm} staff={staff} lines={lines}>
          <FormField label="Assigned Engineer" error={errors.engineerStaffId?.message}>
            {(p) => <FormSelect {...p} control={control} name="engineerStaffId" options={staffSelectOptions(staff)} />}
          </FormField>
          <FormField label="Expected Delivery" error={errors.expectedDate?.message}>
            {(p) => <FormDatePicker {...p} control={control} name="expectedDate" fromYear={new Date().getFullYear()} />}
          </FormField>
        </VisitCard>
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
