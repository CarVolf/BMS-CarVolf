"use client";

import { useState, type ReactNode } from "react";
import { Controller, type UseFormReturn } from "react-hook-form";
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { FormField } from "@/components/forms/form-field";
import { PointsInput } from "@/components/forms/points-input";
import { FormSelect } from "@/components/forms/fields";
import { lineOptions, SOURCE_OPTIONS, VehiclePicker, VehicleSearch, type Can } from "@/features/check-in/new-check-in";
import type { JobProductKey } from "@bms-carvolf/config/products";
import { CustomerVehicleForm, type CustomerVehicleStarter } from "@/features/customers/customer-vehicle-form";
import type { CustomerVehicleResult } from "@bms-carvolf/core/features/customers/customer-vehicle-schema";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import type { OwnerOption } from "@bms-carvolf/core/features/vehicles/schemas";
import type { CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import type { CreateServiceOrderInput, Party } from "@bms-carvolf/core/features/job-sheets/create-schema";
import { CustomerStep, OwnershipStep, ownerOf, type BroughtByDraft } from "./visit-party";

/*
 * Opening a visit, vehicle first: shared by Create Job Card and Create Estimate. Find or register
 * the vehicle, then the customer (the owner unless changed) and how they relate to it, then the
 * visit. Both forms hold these fields at the top level, so the parts here work on the parent's
 * react-hook-form.
 */

export type VisitFields = Pick<
  CreateServiceOrderInput,
  | "vehicleId"
  | "expectedOwnerId"
  | "party"
  | "partyCustomerId"
  | "broughtByName"
  | "broughtByPhone"
  | "broughtByRelation"
  | "broughtByAuthorized"
  | "odometerIn"
  | "source"
  | "productKey"
  | "complaint"
  | "advisorStaffId"
  | "allowSecondOpenJob"
>;
/** The parent form, seen through the visit fields it shares (paths are identical at runtime). */
export type VisitForm = UseFormReturn<VisitFields>;
export type VisitCan = Can & { changeOwner: boolean };
export type VisitStaff = { id: string; name: string }[];
/** What both pages load for the visit steps. */
export type VisitProps = {
  staff: VisitStaff;
  /** The branch's product lines that use job cards; asked only when there are two or more. */
  lines: JobProductKey[];
  prefill: CheckInVehicleOption | null;
  defaultAdvisorId: string | null;
  can: VisitCan;
  /** For Register New Vehicle; null without the Vehicles create right. */
  master: VehicleMasterOptions | null;
  locations: LocationOptions | null;
};

const NO_BROUGHT_BY: BroughtByDraft = { name: "", phone: "", relation: "", authorized: false };

export function visitDefaults({ prefill, staff, lines, defaultAdvisorId }: Pick<VisitProps, "prefill" | "staff" | "lines" | "defaultAdvisorId">) {
  return {
    vehicleId: prefill?.id ?? "",
    expectedOwnerId: prefill?.customerId ?? "",
    partyCustomerId: "",
    broughtByName: "",
    broughtByPhone: "",
    broughtByRelation: "" as const,
    broughtByAuthorized: false,
    odometerIn: prefill?.lastOdometerKm != null ? String(prefill.lastOdometerKm) : "",
    source: "walk_in" as const,
    productKey: lines[0],
    complaint: "",
    advisorStaffId: defaultAdvisorId && staff.some((s) => s.id === defaultAdvisorId) ? defaultAdvisorId : "",
    allowSecondOpenJob: false,
  };
}

export function staffSelectOptions(staff: VisitStaff) {
  return [{ value: "", label: "Not assigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))];
}

/** A just-registered vehicle as the picker shows it. */
function registered(r: CustomerVehicleResult): CheckInVehicleOption {
  return {
    id: r.vehicleId,
    registrationNo: r.registrationNo,
    make: r.make,
    model: r.model,
    modelId: r.modelId,
    customerId: r.customerId,
    customerName: r.customerName,
    customerPhone: r.customerPhone,
    lastOdometerKm: r.odometerKm,
    openJob: null,
  };
}

export type Visit = ReturnType<typeof useVisit>;

/** The vehicle, customer and ownership choices, kept outside the form fields until the save. */
export function useVisit(form: VisitForm, prefill: CheckInVehicleOption | null) {
  const { setValue, formState } = form;
  const [picked, setPicked] = useState<CheckInVehicleOption | null>(prefill);
  const [openJob, setOpenJob] = useState<string | null>(prefill?.openJob?.jobNumber ?? null);
  // The vehicle's owner is the starting customer; the advisor changes it if needed.
  const [customer, setCustomer] = useState<OwnerOption | null>(prefill ? ownerOf(prefill) : null);
  const [party, setParty] = useState<Party | "">(prefill ? "same_owner" : "");
  const [broughtBy, setBroughtBy] = useState<BroughtByDraft>(NO_BROUGHT_BY);
  const [confirmed, setConfirmed] = useState(false);
  const [stepErrors, setStepErrors] = useState<{ customer?: string; party?: string; confirm?: string }>({});

  function chooseCustomer(c: OwnerOption | null, v: CheckInVehicleOption | null = picked) {
    setCustomer(c);
    setBroughtBy(NO_BROUGHT_BY);
    setConfirmed(false);
    setStepErrors({});
    // The owner defaults to Same Owner; anyone else has to be chosen as New Owner or Brought By.
    setParty(c && v && c.id === v.customerId ? "same_owner" : "");
  }

  function chooseParty(p: Party) {
    setParty(p);
    setConfirmed(false);
    setStepErrors({});
  }

  function pick(v: CheckInVehicleOption | null) {
    setPicked(v);
    setValue("expectedOwnerId", v?.customerId ?? "");
    chooseCustomer(v ? ownerOf(v) : null, v);
    setOpenJob(v?.openJob?.jobNumber ?? null);
    setValue("vehicleId", v?.id ?? "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("allowSecondOpenJob", false);
    // Start from the last saved km; the advisor corrects it to what the meter shows now.
    setValue("odometerIn", v?.lastOdometerKm != null ? String(v.lastOdometerKm) : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
  }

  /** Check the customer and ownership steps and fold them into the values; null when one isn't finished. */
  function withParty<T extends VisitFields>(values: T): T | null {
    if (!picked) return values; // the vehicle field reports this one
    const errs: typeof stepErrors = {};
    if (!customer) errs.customer = "Choose the customer for this visit.";
    else if (!party) errs.party = `Choose how ${customer.name} is related to ${picked.registrationNo}.`;
    else if (party === "new_owner" && !confirmed) errs.confirm = "Tick to confirm the new owner.";
    setStepErrors(errs);
    if (Object.keys(errs).length || !customer || !party) return null;
    const linked = party === "new_owner" || (party === "brought_by" && customer.id !== picked.customerId);
    const typed = party === "brought_by" && !linked;
    return {
      ...values,
      party,
      partyCustomerId: linked ? customer.id : "",
      broughtByName: typed ? broughtBy.name : "",
      broughtByPhone: typed ? broughtBy.phone : "",
      broughtByRelation: party === "brought_by" ? broughtBy.relation : "",
      broughtByAuthorized: party === "brought_by" ? broughtBy.authorized : false,
    };
  }

  /** Who is billed: the owner, or the buyer when the vehicle changes hands. */
  const billedCustomerId = party === "new_owner" ? (customer?.id ?? null) : (picked?.customerId ?? null);

  return { picked, pick, openJob, setOpenJob, customer, chooseCustomer, party, chooseParty, broughtBy, setBroughtBy, confirmed, setConfirmed, stepErrors, withParty, billedCustomerId };
}

/** Until a vehicle is chosen: Find Vehicle (already in the garage) and the Register New Vehicle form. */
export function FindVehicle({
  visit,
  error,
  master,
  locations,
  can,
  onDirtyChange,
  footer,
  starter,
}: Pick<VisitProps, "master" | "locations" | "can"> & {
  visit: Visit;
  error?: string;
  onDirtyChange: (dirty: boolean) => void;
  /** Register New Vehicle's buttons. */
  footer: (saving: boolean) => ReactNode;
  starter?: CustomerVehicleStarter | null;
}) {
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Find Vehicle</CardTitle>
        </CardHeader>
        <CardContent>
          <VehicleSearch onPick={visit.pick} error={error} emptyText={master ? "No vehicle matches. Register it below." : "No vehicle matches."} />
        </CardContent>
      </Card>
      {master && locations ? (
        <CustomerVehicleForm
          id="job-card-register-vehicle"
          starter={starter}
          vehicleFirst
          master={master}
          locations={locations}
          canCreateCustomer={can.createCustomer}
          onDirtyChange={onDirtyChange}
          onSaved={(r) => visit.pick(registered(r))}
          footer={footer}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Registering a new vehicle needs the Vehicles create right. Search for a vehicle already in the garage.</p>
      )}
    </>
  );
}

/** The chosen vehicle with its open-job warning, the customer and, when needed, how they relate to it. */
export function VehicleCard({
  visit,
  form,
  can,
  openJobAction,
}: {
  visit: Visit;
  form: VisitForm;
  can: VisitCan;
  /** In the open-job warning, above the second-job tick: e.g. a way into that visit. */
  openJobAction?: ReactNode;
}) {
  const { picked, customer, stepErrors } = visit;
  const errors = form.formState.errors;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Vehicle</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <VehiclePicker value={picked} onChange={visit.pick} can={can} vehicleFirst error={errors.vehicleId?.message} />
        {picked && visit.openJob && (
          <div role="alert" className="flex flex-col gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
            <p className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                <span className="font-mono">{picked.registrationNo}</span> already has an open job, <span className="font-mono">{visit.openJob}</span>. Continue only if this is a separate visit.
              </span>
            </p>
            {openJobAction}
            <Controller
              control={form.control}
              name="allowSecondOpenJob"
              render={({ field }) => (
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={Boolean(field.value)} onCheckedChange={(v) => field.onChange(Boolean(v))} />
                  Start a second job for this vehicle
                </label>
              )}
            />
          </div>
        )}
        {picked && (
          <CustomerStep vehicle={picked} value={customer} onChange={(c) => visit.chooseCustomer(c)} canCreateCustomer={can.createCustomer} error={stepErrors.customer} />
        )}
        {picked && customer && (
          <OwnershipStep
            vehicle={picked}
            customer={customer}
            party={visit.party}
            onParty={visit.chooseParty}
            broughtBy={visit.broughtBy}
            onBroughtBy={visit.setBroughtBy}
            confirmed={visit.confirmed}
            onConfirmed={visit.setConfirmed}
            canChangeOwner={can.changeOwner}
            errors={{
              party: stepErrors.party ?? errors.party?.message ?? errors.partyCustomerId?.message,
              confirm: stepErrors.confirm,
              name: errors.broughtByName?.message,
              phone: errors.broughtByPhone?.message,
              relation: errors.broughtByRelation?.message,
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Product line (when there is a choice), odometer, source, work requested and service advisor. */
export function VisitCard({ visit, form, staff, lines, children }: { visit: Visit; form: VisitForm; staff: VisitStaff; lines: JobProductKey[]; /** More fields in the advisor's row. */ children?: ReactNode }) {
  const { control, register, formState } = form;
  const errors = formState.errors;
  const lastKm = visit.picked?.lastOdometerKm;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Visit</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {lines.length > 1 && (
          <FormField label="Product Line" required error={errors.productKey?.message}>
            {(p) => <FormSelect {...p} control={control} name="productKey" options={lineOptions(lines)} />}
          </FormField>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField label="Odometer (km)" required error={errors.odometerIn?.message} help={lastKm != null ? `Last saved: ${lastKm.toLocaleString("en-IN")} km` : undefined}>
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
            {(p) => <FormSelect {...p} control={control} name="advisorStaffId" options={staffSelectOptions(staff)} />}
          </FormField>
          {children}
        </div>
      </CardContent>
    </Card>
  );
}
