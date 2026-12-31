"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { AlertTriangle, CarFront, Plus, Search, X } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@bms-carvolf/ui/sheet";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { FormSelect } from "@/components/forms/fields";
import { JOB_SOURCES } from "@bms-carvolf/core/config/checklists";
import type { CustomerVehicleStarter } from "@/features/customers/customer-vehicle-form";
import { CustomerVehicleSheet } from "@/features/customers/customer-vehicle-shells";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { checkIn, searchCheckInVehicles } from "@bms-carvolf/core/features/check-in/actions";
import type { Arrival } from "@bms-carvolf/core/features/appointments/queries";
import { ArrivalNote } from "@/features/appointments/arrival-note";
import { checkInSchema, SOURCE_KEYS, type CheckInInput, type CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import { productLabel, type JobProductKey } from "@bms-carvolf/config/products";
import { Presence } from "@bms-carvolf/ui/presence";

export type Can = { createCustomer: boolean; createVehicle: boolean };
type Staff = { id: string; name: string }[];
/** "New Check-In" in the page header; opens straight away for /check-in?vehicle=<id>. */
export function NewCheckInButton({
  staff,
  lines,
  prefill,
  defaultAdvisorId,
  can,
  defaultOpen = false,
  arrival = null,
}: {
  staff: Staff;
  /** The branch's product lines that use job cards. */
  lines: JobProductKey[];
  prefill: CheckInVehicleOption | null;
  defaultAdvisorId: string | null;
  can: Can;
  /** Open on arrival (?new=1 from Quick Operations). */
  defaultOpen?: boolean;
  /** Checking in for a booking (?appointment=<id>). */
  arrival?: Arrival | null;
}) {
  const [open, setOpen] = useState(Boolean(prefill) || Boolean(arrival) || defaultOpen);
  const [dirty, setDirty] = useState(false);
  const unsaved = useUnsavedChanges(open && dirty);
  const close = unsaved.guardOpenChange(setOpen);
  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetTrigger asChild>
        <Button>
          <Plus />
          New Check-In
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:720px]">
        <SheetHeader>
          <SheetTitle>New Check-In</SheetTitle>
          <SheetDescription>Find the vehicle, record how it arrived and what the customer reports. Creates the Job ID.</SheetDescription>
        </SheetHeader>
        <Presence open={open}>
          {() => (
            <CheckInForm
              staff={staff}
              lines={lines}
              prefill={prefill}
              arrival={arrival}
              defaultAdvisorId={defaultAdvisorId}
              can={can}
              onDirtyChange={setDirty}
              onCancel={() => close(false)}
              onDone={() => setOpen(false)}
            />
          )}
        </Presence>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}

/** Product lines to choose from on a new job; ask only when there are two or more. */
export const lineOptions = (lines: readonly JobProductKey[]) => lines.map((l) => ({ value: l, label: productLabel(l) }));

export const SOURCE_OPTIONS = SOURCE_KEYS.map((k) => ({ value: k, label: JOB_SOURCES[k] }));

function CheckInForm({
  staff,
  lines,
  prefill,
  arrival,
  defaultAdvisorId,
  can,
  onDirtyChange,
  onCancel,
  onDone,
}: {
  staff: Staff;
  /** The branch's product lines that use job cards. */
  lines: JobProductKey[];
  prefill: CheckInVehicleOption | null;
  arrival: Arrival | null;
  defaultAdvisorId: string | null;
  can: Can;
  /** A vehicle picked or anything typed, and not being saved: closing asks first. */
  onDirtyChange: (dirty: boolean) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<CheckInVehicleOption | null>(prefill);
  const [openJob, setOpenJob] = useState<string | null>(prefill?.openJob?.jobNumber ?? null);
  const form = useForm<CheckInInput>({
    resolver: zodResolver(checkInSchema, undefined, { raw: true }) as never,
    defaultValues: {
      vehicleId: prefill?.id ?? "",
      odometerIn: prefill?.lastOdometerKm != null ? String(prefill.lastOdometerKm) : "",
      source: arrival ? "appointment" : "walk_in",
      productKey: lines[0],
      complaint: arrival?.work ?? "",
      appointmentId: arrival?.id ?? "",
      advisorStaffId: defaultAdvisorId && staff.some((s) => s.id === defaultAdvisorId) ? defaultAdvisorId : "",
      allowSecondOpenJob: false,
    },
  });
  const { register, handleSubmit, control, setValue, setError, formState } = form;
  const errors = formState.errors;
  const unsavedEdits = formState.isDirty && !pending;
  useEffect(() => {
    onDirtyChange(unsavedEdits);
    return () => onDirtyChange(false);
  }, [unsavedEdits, onDirtyChange]);
  const staffOptions = [{ value: "", label: "Not assigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))];

  function pick(v: CheckInVehicleOption | null) {
    setPicked(v);
    setOpenJob(v?.openJob?.jobNumber ?? null);
    setValue("vehicleId", v?.id ?? "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("allowSecondOpenJob", false);
    // Start from the last saved km; the advisor corrects it to what the meter shows now.
    setValue("odometerIn", v?.lastOdometerKm != null ? String(v.lastOdometerKm) : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
  }

  function submit(values: CheckInInput) {
    startTransition(async () => {
      const r = await checkIn(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof CheckInInput, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      if ("openJob" in r.data) {
        setOpenJob(r.data.openJob.jobNumber);
        toast.error(`This vehicle already has an open job, ${r.data.openJob.jobNumber}. Confirm below to start another.`);
        return;
      }
      toast.success(r.message);
      onDone();
      router.replace(`/check-in?job=${r.data.id}`, { scroll: false });
    });
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4 px-4" noValidate>
      {arrival && <ArrivalNote arrival={arrival} />}
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-1 text-sm font-medium text-muted-foreground">Vehicle</legend>
        <VehiclePicker value={picked} onChange={pick} can={can} starter={arrival} error={errors.vehicleId?.message} />
        {picked && openJob && (
          <div role="alert" className="flex flex-col gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
            <p className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                <span className="font-mono">{picked.registrationNo}</span> already has an open job,{" "}
                <span className="font-mono">{openJob}</span>
                . Continue only if this is a separate visit.
              </span>
            </p>
            <Controller
              control={control}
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
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-1 text-sm font-medium text-muted-foreground">Visit</legend>
        {lines.length > 1 && (
          <FormField label="Product Line" required error={errors.productKey?.message}>
            {(p) => <FormSelect {...p} control={control} name="productKey" options={lineOptions(lines)} />}
          </FormField>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField label="Odometer (km)" required error={errors.odometerIn?.message} help={picked?.lastOdometerKm != null ? `Last saved: ${picked.lastOdometerKm.toLocaleString("en-IN")} km` : undefined}>
            {(p) => <Input {...p} {...register("odometerIn")} inputMode="numeric" autoComplete="off" placeholder="45210" />}
          </FormField>
          <FormField label="Source" required error={errors.source?.message}>
            {(p) => <FormSelect {...p} control={control} name="source" options={SOURCE_OPTIONS} />}
          </FormField>
        </div>
        <FormField label="Complaint" required error={errors.complaint?.message} help="In the customer's words: what, since when, and when it happens.">
          {(p) => <Textarea {...p} {...register("complaint")} rows={3} maxLength={1000} placeholder="Grinding noise from the front when braking, since last week." />}
        </FormField>
        <FormField label="Service Advisor" error={errors.advisorStaffId?.message}>
          {(p) => <FormSelect {...p} control={control} name="advisorStaffId" options={staffOptions} />}
        </FormField>
      </fieldset>

      <SheetFooter className="sticky bottom-0 -mx-4 flex-row justify-end gap-2 border-t border-border bg-card">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Checking In…" : "Check In Vehicle"}
        </Button>
      </SheetFooter>
    </form>
  );
}

// ---------- Vehicle: find by registration or mobile, or add a customer and vehicle ----------

export function VehiclePicker({
  value,
  onChange,
  can,
  error,
  vehicleFirst = false,
  starter,
}: {
  value: CheckInVehicleOption | null;
  onChange: (v: CheckInVehicleOption | null) => void;
  can: Can;
  error?: string;
  /** Create Job Card: "Register New Vehicle" (vehicle, then owner) and the owner labelled as such. */
  vehicleFirst?: boolean;
  starter?: CustomerVehicleStarter | null;
}) {
  const [adding, setAdding] = useState(false);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">
            <span className="font-mono">{value.registrationNo}</span> · {value.make} {value.model}
          </p>
          <p className="text-xs text-muted-foreground">
            {vehicleFirst && "Current owner: "}
            {value.customerName} · <span className="tabular-nums">{formatMobile(value.customerPhone)}</span>
          </p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
          <X />
          Change
        </Button>
      </div>
    );
  }
  return (
    <>
      <VehicleSearch onPick={onChange} onNew={can.createVehicle ? () => setAdding(true) : undefined} newLabel={vehicleFirst ? "Register New Vehicle" : "Add Customer & Vehicle"} error={error} />
      {/* A new arrival is added with the same Add Customer & Vehicle form used everywhere. */}
      <Presence open={adding}>
        {(o) => (
          <CustomerVehicleSheet
            open={o}
            onOpenChange={setAdding}
            canCreateCustomer={can.createCustomer}
            vehicleFirst={vehicleFirst}
            starter={starter}
            onSaved={(r) =>
              onChange({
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
              })
            }
          />
        )}
      </Presence>
    </>
  );
}

export function VehicleSearch({
  onPick,
  onNew,
  newLabel = "Add Customer & Vehicle",
  emptyText,
  error,
}: {
  onPick: (v: CheckInVehicleOption) => void;
  onNew?: () => void;
  newLabel?: string;
  /** Shown when nothing matches; defaults to pointing at the add button. */
  emptyText?: string;
  error?: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<CheckInVehicleOption[] | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(() => {
      startTransition(async () => {
        const r = await searchCheckInVehicles(term);
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        setResults(r.data);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const showResults = q.trim().length >= 2 && results !== null;

  return (
    <div className="flex flex-col gap-2">
      <FormField label="Find Vehicle" required error={error} help="Registration number, VIN, owner's mobile or owner's name. A mobile lists every vehicle that customer owns.">
        {(p) => (
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                {...p}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                placeholder="MH 12 AB 3456 or 98290 12345"
                autoComplete="off"
                className="pl-9"
                role="combobox"
                aria-expanded={showResults}
                aria-controls="check-in-vehicle-results"
              />
            </div>
            {onNew && (
              <Button type="button" variant="outline" onClick={onNew}>
                <CarFront />
                {newLabel}
              </Button>
            )}
          </div>
        )}
      </FormField>
      {showResults && (
        <div id="check-in-vehicle-results" className="rounded-md border border-border" aria-live="polite">
          {results.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">
              {pending ? "Searching…" : (emptyText ?? (onNew ? `No vehicle matches. Use ${newLabel}.` : "No vehicle matches."))}
            </p>
          ) : (
            <ul role="listbox" className="max-h-72 overflow-y-auto">
              {results.map((v) => (
                <li key={v.id} role="option" aria-selected={false} className="border-b border-border last:border-0">
                  <button
                    type="button"
                    onClick={() => onPick(v)}
                    className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground">
                        <span className="font-mono">{v.registrationNo}</span> · {v.make} {v.model}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {v.customerName} · <span className="tabular-nums">{formatMobile(v.customerPhone)}</span>
                      </span>
                    </span>
                    {v.openJob && (
                      <span className="shrink-0 text-xs text-warning-text">
                        Open job <span className="font-mono">{v.openJob.jobNumber}</span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
