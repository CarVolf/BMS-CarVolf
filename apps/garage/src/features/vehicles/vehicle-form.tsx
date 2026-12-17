"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ComboboxInput, FormDatePicker, SelectInput } from "@/components/forms/fields";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import { registrationKey } from "@bms-carvolf/core/lib/numbering";
import { formatRegistration, isValidRegistration } from "@bms-carvolf/core/lib/validation";
import { checkRegistration, createVehicle, updateVehicle } from "@bms-carvolf/core/features/vehicles/actions";
import { OwnerPicker } from "./owner-picker";
import { fuelAndTransmission, optionChoices } from "@bms-carvolf/core/features/vehicles/options";
import { vehicleSchema, type OwnerOption, type VehicleInput } from "@bms-carvolf/core/features/vehicles/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

const CUSTOM = "__custom__";
type Existing = { id: string; registrationNo: string; make: string; model: string; ownerName: string };

const EMPTY: VehicleInput = { registrationNo: "", make: "", model: "", variant: "", variantId: "" };

type BodyProps = {
  master: VehicleMasterOptions;
  vehicleId?: string;
  defaults?: Partial<VehicleInput>;
  /** Create mode only. */
  owner?: { value: OwnerOption | null; onChange: (o: OwnerOption | null) => void; canCreateCustomer: boolean };
  onSaved: (result: { id: string }) => void;
  footer: (pending: boolean) => React.ReactNode;
  /** Reports unsaved edits (dirty and not saving) to the parent's `useUnsavedChanges`. */
  onDirtyChange: (dirty: boolean) => void;
  className?: string;
  sectioned?: boolean;
};

const OTHER = { value: CUSTOM, label: "Other (not listed)" };
const NOT_SPECIFIED = { value: "", label: "Not specified" };

const eq = (a: string, b: string | undefined) => a.trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Initial master selections for an existing vehicle, matched by name (variant by id). */
function initialChoices(master: VehicleMasterOptions, d: Partial<VehicleInput>) {
  const make = master.makes.find((m) => eq(m.name, d.make));
  const makeChoice = make ? make.id : d.make ? CUSTOM : "";
  const model = make ? master.models.find((m) => m.makeId === make.id && eq(m.name, d.model)) : undefined;
  const modelChoice = model ? model.id : d.model ? CUSTOM : "";
  const variant = model && d.variantId ? master.variants.find((v) => v.id === d.variantId && v.modelId === model.id) : undefined;
  const variantChoice = variant ? variant.id : d.variant ? CUSTOM : "";
  return { makeChoice, modelChoice, variantChoice };
}

function Section({ title, sectioned, children }: { title: string; sectioned?: boolean; children: React.ReactNode }) {
  return sectioned ? (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  ) : (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-1 text-sm font-medium text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

function VehicleFormBody({ master, vehicleId, defaults, owner, onSaved, footer, onDirtyChange, className, sectioned }: BodyProps) {
  const [pending, startTransition] = useTransition();
  const form = useForm<VehicleInput>({
    // raw: submit the user's input; the server action parses (and transforms) it once.
    resolver: zodResolver(vehicleSchema, undefined, { raw: true }) as never,
    defaultValues: { ...EMPTY, ...defaults },
  });
  const { register, handleSubmit, setError, setValue, control, formState } = form;
  const errors = formState.errors as FieldErrors<VehicleInput & { customerId: string }>;
  const [ownerError, setOwnerError] = useState<string | undefined>();
  const unsavedEdits = formState.isDirty && !pending;
  useEffect(() => {
    onDirtyChange(unsavedEdits);
    return () => onDirtyChange(false);
  }, [unsavedEdits, onDirtyChange]);

  const initial = useMemo(() => initialChoices(master, defaults ?? {}), [master, defaults]);
  const [makeChoice, setMakeChoice] = useState(initial.makeChoice);
  const [modelChoice, setModelChoice] = useState(initial.modelChoice);
  const [variantChoice, setVariantChoice] = useState(initial.variantChoice);
  const models = useMemo(() => (makeChoice && makeChoice !== CUSTOM ? master.models.filter((m) => m.makeId === makeChoice) : []), [master.models, makeChoice]);
  const variants = useMemo(
    () => (modelChoice && modelChoice !== CUSTOM ? master.variants.filter((v) => v.modelId === modelChoice) : []),
    [master.variants, modelChoice],
  );
  const makeOptions = useMemo(() => [...master.makes.map((m) => ({ value: m.id, label: m.name })), OTHER], [master.makes]);
  const modelOptions = useMemo(() => (makeChoice ? [...models.map((m) => ({ value: m.id, label: m.name })), OTHER] : []), [models, makeChoice]);
  const variantOptions = useMemo(
    () =>
      modelChoice
        ? [...variants.map((v) => ({ value: v.id, label: `${v.name} (${fuelAndTransmission(master, v)})` })), OTHER]
        : [],
    [variants, modelChoice, master],
  );
  const fuelOptions = useMemo(() => [NOT_SPECIFIED, ...optionChoices(master.fuels, defaults?.fuel)], [master.fuels, defaults?.fuel]);
  const transmissionOptions = useMemo(
    () => [NOT_SPECIFIED, ...optionChoices(master.transmissions, defaults?.transmission)],
    [master.transmissions, defaults?.transmission],
  );

  // Live duplicate check on the registration number.
  const registration = useWatch({ control, name: "registrationNo" }) ?? "";
  const [existing, setExisting] = useState<Existing | null>(null);
  useEffect(() => {
    if (!isValidRegistration(registration)) return;
    const t = setTimeout(async () => {
      const r = await checkRegistration(registration, vehicleId);
      if (r.ok) setExisting(r.data.existing);
    }, 350);
    return () => clearTimeout(t);
  }, [registration, vehicleId]);
  const duplicate = existing && registrationKey(existing.registrationNo) === registrationKey(registration) ? existing : null;

  function pickMake(value: string) {
    setMakeChoice(value);
    setModelChoice("");
    setVariantChoice("");
    setValue("make", value && value !== CUSTOM ? (master.makes.find((m) => m.id === value)?.name ?? "") : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("model", "");
    setValue("variant", "");
    setValue("variantId", "");
  }
  function pickModel(value: string) {
    setModelChoice(value);
    setVariantChoice("");
    setValue("model", value && value !== CUSTOM ? (models.find((m) => m.id === value)?.name ?? "") : "", { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue("variant", "");
    setValue("variantId", "");
  }
  function pickVariant(value: string) {
    setVariantChoice(value);
    const v = variants.find((x) => x.id === value);
    setValue("variant", v?.name ?? "", { shouldDirty: true });
    setValue("variantId", v?.id ?? "");
    if (v) {
      setValue("fuel", v.fuel);
      setValue("transmission", v.transmission);
    }
  }

  function submit(values: VehicleInput) {
    if (owner && !owner.value) {
      setOwnerError("Choose the owner, or add a new customer.");
      return;
    }
    setOwnerError(undefined);
    startTransition(async () => {
      const result = vehicleId ? await updateVehicle(vehicleId, values) : await createVehicle({ ...values, customerId: owner!.value!.id });
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) {
          if (field === "customerId") setOwnerError(messages[0]);
          else setError(field as keyof VehicleInput, { message: messages[0] });
        }
        toast.error(result.message);
        return;
      }
      if ("existing" in result.data) {
        setExisting(result.data.existing);
        setError("registrationNo", { message: "This registration is already in your garage." });
        return;
      }
      toast.success(result.message);
      onSaved(result.data);
    });
  }

  const dateField = (name: "insuranceExpiry" | "pucExpiry" | "rcExpiry" | "warrantyExpiry" | "nextServiceDue", label: string) => (
    <FormField label={label} error={errors[name]?.message}>
      {(p) => <FormDatePicker {...p} control={control} name={name} fromYear={2000} />}
    </FormField>
  );

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className={className} noValidate>
      {owner && (
        <Section sectioned={sectioned} title="Owner">
          <OwnerPicker value={owner.value} onChange={owner.onChange} canCreateCustomer={owner.canCreateCustomer} error={ownerError} />
        </Section>
      )}

      <Section sectioned={sectioned} title="Vehicle">
        <FormField label="Registration Number" required error={errors.registrationNo?.message} help="Formatted automatically, e.g. RJ14-UF-9666 or 26BH-9666-VV.">
          {(p) => (
            <Input
              {...p}
              {...register("registrationNo", {
                onBlur: (e) => {
                  const v = e.target.value as string;
                  if (isValidRegistration(v)) setValue("registrationNo", formatRegistration(v));
                },
              })}
              className="font-mono uppercase sm:max-w-xs"
              autoComplete="off"
              placeholder="RJ14-UF-9666"
            />
          )}
        </FormField>
        {duplicate && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
            <p className="flex items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" />
              <span>
                <span className="font-mono">{duplicate.registrationNo}</span> is already registered: {duplicate.make} {duplicate.model}, owned by {duplicate.ownerName}.
              </span>
            </p>
            <Button size="sm" variant="outline" asChild><Link href={`/vehicles/${duplicate.id}`} {...NEW_TAB}>Open Existing Vehicle</Link></Button>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Make" required error={errors.make?.message}>
            {(p) => (
              <div className="flex flex-col gap-1.5">
                <ComboboxInput {...p} value={makeChoice} onChange={pickMake} options={makeOptions} placeholder="Select make" />
                {makeChoice === CUSTOM && <Input aria-label="Make name" {...register("make")} placeholder="Make name" autoComplete="off" />}
              </div>
            )}
          </FormField>
          <FormField label="Model" required error={errors.model?.message}>
            {(p) =>
              makeChoice === CUSTOM ? (
                <Input {...p} {...register("model")} autoComplete="off" />
              ) : (
                <div className="flex flex-col gap-1.5">
                  <ComboboxInput
                    {...p}
                    value={modelChoice}
                    onChange={pickModel}
                    options={modelOptions}
                    disabled={!makeChoice}
                    placeholder={makeChoice ? "Select model" : "Choose a make first"}
                  />
                  {modelChoice === CUSTOM && <Input aria-label="Model name" {...register("model")} placeholder="Model name" autoComplete="off" />}
                </div>
              )
            }
          </FormField>
          <FormField label="Variant" error={errors.variant?.message}>
            {(p) =>
              makeChoice === CUSTOM || modelChoice === CUSTOM ? (
                <Input {...p} {...register("variant")} autoComplete="off" />
              ) : (
                <div className="flex flex-col gap-1.5">
                  <ComboboxInput
                    {...p}
                    value={variantChoice}
                    onChange={pickVariant}
                    options={variantOptions}
                    disabled={!modelChoice}
                    placeholder={modelChoice ? "Select variant" : "Choose a model first"}
                  />
                  {variantChoice === CUSTOM && <Input aria-label="Variant name" {...register("variant")} placeholder="Variant name" autoComplete="off" />}
                </div>
              )
            }
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Year" error={errors.year?.message}>
            {(p) => <Input {...p} {...register("year")} inputMode="numeric" maxLength={4} placeholder="2021" />}
          </FormField>
          <FormField label="Fuel" error={errors.fuel?.message}>
            {(p) => (
              <Controller
                control={control}
                name="fuel"
                render={({ field }) => (
                  <SelectInput
                    {...p}
                    value={field.value ?? ""}
                    onChange={(v) => field.onChange(v || undefined)}
                    onBlur={field.onBlur}
                    options={fuelOptions}
                    placeholder="Not specified"
                  />
                )}
              />
            )}
          </FormField>
          <FormField label="Transmission" error={errors.transmission?.message}>
            {(p) => (
              <Controller
                control={control}
                name="transmission"
                render={({ field }) => (
                  <SelectInput
                    {...p}
                    value={field.value ?? ""}
                    onChange={(v) => field.onChange(v || undefined)}
                    onBlur={field.onBlur}
                    options={transmissionOptions}
                    placeholder="Not specified"
                  />
                )}
              />
            )}
          </FormField>
          <FormField label="Colour" error={errors.colour?.message}>
            {(p) => <Input {...p} {...register("colour")} placeholder="Pearl White" />}
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="VIN" error={errors.vin?.message} help="Chassis number, 17 characters.">
            {(p) => <Input {...p} {...register("vin")} className="font-mono uppercase" maxLength={17} autoComplete="off" />}
          </FormField>
          <FormField label="Engine No." error={errors.engineNo?.message}>
            {(p) => <Input {...p} {...register("engineNo")} className="font-mono uppercase" maxLength={30} autoComplete="off" />}
          </FormField>
          <FormField label="Odometer (km)" error={errors.odometerKm?.message}>
            {(p) => <Input {...p} {...register("odometerKm")} inputMode="numeric" placeholder="42310" />}
          </FormField>
        </div>
      </Section>

      <Section sectioned={sectioned} title="Documents">
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Insurance Provider" error={errors.insuranceProvider?.message}>
            {(p) => <Input {...p} {...register("insuranceProvider")} placeholder="ICICI Lombard" />}
          </FormField>
          <FormField label="Policy No." error={errors.insurancePolicyNo?.message}>
            {(p) => <Input {...p} {...register("insurancePolicyNo")} className="font-mono" autoComplete="off" />}
          </FormField>
          {dateField("insuranceExpiry", "Insurance Expiry")}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {dateField("pucExpiry", "PUC Expiry")}
          {dateField("rcExpiry", "RC Expiry")}
          {dateField("warrantyExpiry", "Warranty Expiry")}
        </div>
      </Section>

      <Section sectioned={sectioned} title="Next Service">
        <div className="grid gap-4 sm:grid-cols-3">
          {dateField("nextServiceDue", "Next Service Date")}
          <FormField label="Next Service (km)" error={errors.nextServiceKm?.message}>
            {(p) => <Input {...p} {...register("nextServiceKm")} inputMode="numeric" placeholder="50000" />}
          </FormField>
        </div>
        <FormField label="Notes" error={errors.notes?.message}>
          {(p) => <Textarea {...p} {...register("notes")} rows={3} />}
        </FormField>
      </Section>

      {footer(pending)}
    </form>
  );
}

/** Edit sheet on the profile page. */
export function EditVehicleSheet({
  open,
  onOpenChange,
  master,
  vehicleId,
  defaults,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  master: VehicleMasterOptions;
  vehicleId: string;
  defaults: Partial<VehicleInput>;
}) {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const unsaved = useUnsavedChanges(open && dirty);
  const close = unsaved.guardOpenChange(onOpenChange);
  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:720px]">
        <SheetHeader>
          <SheetTitle>Edit Vehicle</SheetTitle>
          <SheetDescription>To change the owner, use Change Owner on the profile.</SheetDescription>
        </SheetHeader>
        <VehicleFormBody
          master={master}
          vehicleId={vehicleId}
          defaults={defaults}
          onDirtyChange={setDirty}
          onSaved={() => {
            onOpenChange(false);
            router.refresh();
          }}
          className="flex flex-col gap-4 px-4"
          footer={(pending) => (
            <SheetFooter className="sticky bottom-0 -mx-4 flex-row justify-end gap-2 border-t border-border bg-card">
              <Button type="button" variant="ghost" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save Changes"}
              </Button>
            </SheetFooter>
          )}
        />
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
