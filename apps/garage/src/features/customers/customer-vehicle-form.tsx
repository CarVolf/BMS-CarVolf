"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Controller, useForm, useWatch, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { AlertTriangle, Search, X } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@bms-carvolf/ui/input-group";
import { segmentedItem, segmentedItemActive, segmentedTrack } from "@bms-carvolf/ui/segmented";
import { FormField } from "@/components/forms/form-field";
import { ComboboxInput, FormDatePicker, SelectInput } from "@/components/forms/fields";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import { checkRegistration, searchOwners } from "@bms-carvolf/core/features/vehicles/actions";
import { type OwnerOption } from "@bms-carvolf/core/features/vehicles/schemas";
import { fuelAndTransmission, optionChoices } from "@bms-carvolf/core/features/vehicles/options";
import { ScanVinButton } from "@/features/vehicles/vin-scanner";
import { registrationKey } from "@bms-carvolf/core/lib/numbering";
import { decodeVin } from "@bms-carvolf/core/lib/vin";
import { cn } from "@bms-carvolf/ui/utils";
import { formatMobile, formatRegistration, isValidRegistration } from "@bms-carvolf/core/lib/validation";
import { CHANNEL_LABELS, CHANNELS, GENDER_LABELS, GENDERS } from "@bms-carvolf/core/features/customers/schemas";
import { createCustomerWithVehicle } from "@bms-carvolf/core/features/customers/customer-vehicle-actions";
import { customerVehicleSchema, type CustomerVehicleInput, type CustomerVehicleResult } from "@bms-carvolf/core/features/customers/customer-vehicle-schema";

const CUSTOM = "__custom__";

/** A complete Indian mobile as 10 digits (drops +91, 0 and spaces), or "" while still typing. */
function tenDigits(value: string): string {
  const d = value.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? d : "";
}
const OTHER = { value: CUSTOM, label: "Other (not listed)" };
const GENDER_OPTIONS = GENDERS.map((g) => ({ value: g, label: GENDER_LABELS[g] }));
const CHANNEL_OPTIONS = CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }));

const EMPTY: CustomerVehicleInput = {
  existingCustomerId: "",
  customer: {
    type: "individual",
    name: "",
    companyName: "",
    gstin: "",
    phone: "",
    whatsappSame: true,
    whatsapp: "",
    email: "",
    dateOfBirth: "",
    gender: "",
    preferredChannel: "whatsapp",
    addressLine1: "",
    stateId: "",
    cityId: "",
    pincode: "",
  },
  vehicle: { vin: "", registrationNo: "", make: "", model: "", variant: "", variantId: "", fuel: "" as never, engineNo: "", transmission: "", colour: "", year: "", odometerKm: "" },
};

/** What an appointment already says about a new customer and their vehicle. */
export type CustomerVehicleStarter = { name: string; phone: string; registrationNo: string | null };

export type CustomerVehicleFormProps = {
  /** Typed in for the person to check, not saved until they do. */
  starter?: CustomerVehicleStarter | null;
  master: VehicleMasterOptions;
  locations: LocationOptions;
  /** Start with this customer picked (Add Vehicle from a customer's profile). */
  initialCustomer?: OwnerOption | null;
  /** Without the customers create right, only existing customers can be picked. */
  canCreateCustomer: boolean;
  onSaved: (result: CustomerVehicleResult) => void;
  /** Renders the buttons; the page and the sheet place them differently. */
  footer: (pending: boolean) => React.ReactNode;
  /** Reports unsaved edits to the parent's `useUnsavedChanges`. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Sheet: sections without cards. */
  compact?: boolean;
  /** Vehicle section first, customer section titled as the owner (Create Job Card → Register New Vehicle). */
  vehicleFirst?: boolean;
  id?: string;
};

function Section({ title, description, action, compact, children }: { title: string; description: string; action?: React.ReactNode; compact?: boolean; children: React.ReactNode }) {
  if (compact) {
    return (
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          {action}
        </div>
        {children}
      </section>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">{children}</CardContent>
    </Card>
  );
}

/**
 * Add Customer & Vehicle: the one form for a new customer anywhere in the garage app (Vehicles &
 * Customers, Check-In, Job Card, Invoice). The customer name searches existing customers
 * first; picking one adds only the vehicle to them.
 */
export function CustomerVehicleForm({ master, locations, initialCustomer = null, starter = null, canCreateCustomer, onSaved, footer, onDirtyChange, compact, vehicleFirst = false, id = "customer-vehicle-form" }: CustomerVehicleFormProps) {
  const [pending, startTransition] = useTransition();
  const form = useForm<CustomerVehicleInput>({
    resolver: zodResolver(customerVehicleSchema, undefined, { raw: true }) as never,
    defaultValues: {
      ...EMPTY,
      existingCustomerId: initialCustomer?.id ?? "",
      ...(starter && {
        customer: { ...(EMPTY.customer as object), name: starter.name, phone: starter.phone.slice(-10) } as CustomerVehicleInput["customer"],
        vehicle: { ...EMPTY.vehicle, registrationNo: starter.registrationNo ?? "" },
      }),
    },
  });
  const { register, handleSubmit, setValue, setError, control, formState } = form;
  const errors = formState.errors as FieldErrors<CustomerVehicleInput>;
  const ce = (errors.customer ?? {}) as Record<string, { message?: string } | undefined>;
  const ve = (errors.vehicle ?? {}) as Record<string, { message?: string } | undefined>;
  const [picked, setPicked] = useState<OwnerOption | null>(initialCustomer);
  const [duplicates, setDuplicates] = useState<{ id: string; name: string; code: string }[] | null>(null);

  const dirty = formState.isDirty && !pending;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const type = useWatch({ control, name: "customer.type" });
  const whatsappSame = useWatch({ control, name: "customer.whatsappSame" });
  const phone = useWatch({ control, name: "customer.phone" });
  // A known mobile: offer the customer who has it, so the vehicle is linked to them instead of a copy.
  const mobile = tenDigits(phone ?? "");
  const [phoneMatches, setPhoneMatches] = useState<{ mobile: string; list: OwnerOption[] } | null>(null);
  useEffect(() => {
    if (!mobile) return;
    const t = setTimeout(async () => {
      const r = await searchOwners(mobile);
      if (r.ok) setPhoneMatches({ mobile, list: r.data.filter((o) => o.phone === `+91${mobile}`).slice(0, 3) });
    }, 300);
    return () => clearTimeout(t);
  }, [mobile]);
  const sameMobile = !picked && mobile && phoneMatches?.mobile === mobile ? phoneMatches.list : [];
  const stateId = useWatch({ control, name: "customer.stateId" });
  const stateOptions = useMemo(() => locations.states.map((s) => ({ value: s.id, label: s.name })), [locations.states]);
  const cityOptions = useMemo(() => locations.cities.filter((c) => c.stateId === stateId).map((c) => ({ value: c.id, label: c.name })), [locations.cities, stateId]);

  // ---------- Customer name: search existing customers ----------
  const name = useWatch({ control, name: "customer.name" }) ?? "";
  const [matches, setMatches] = useState<OwnerOption[] | null>(null);
  const [nameFocused, setNameFocused] = useState(false);
  useEffect(() => {
    const term = name.trim();
    if (picked || term.length < 2) return;
    const t = setTimeout(async () => {
      const r = await searchOwners(term);
      if (r.ok) setMatches(r.data.slice(0, 6));
    }, 250);
    return () => clearTimeout(t);
  }, [name, picked]);
  function pickCustomer(o: OwnerOption | null) {
    setPicked(o);
    setMatches(null);
    setValue("existingCustomerId", o?.id ?? "", { shouldDirty: true });
  }

  // ---------- Vehicle: master pickers ----------
  const [makeChoice, setMakeChoice] = useState("");
  const [modelChoice, setModelChoice] = useState("");
  const [variantChoice, setVariantChoice] = useState("");
  const models = useMemo(() => (makeChoice && makeChoice !== CUSTOM ? master.models.filter((m) => m.makeId === makeChoice) : []), [master.models, makeChoice]);
  const variants = useMemo(() => (modelChoice && modelChoice !== CUSTOM ? master.variants.filter((v) => v.modelId === modelChoice) : []), [master.variants, modelChoice]);
  const makeOptions = useMemo(() => [...master.makes.map((m) => ({ value: m.id, label: m.name })), OTHER], [master.makes]);
  const modelOptions = useMemo(() => (makeChoice ? [...models.map((m) => ({ value: m.id, label: m.name })), OTHER] : []), [models, makeChoice]);
  const variantOptions = useMemo(
    () => (modelChoice && modelChoice !== CUSTOM ? variants.map((v) => ({ value: v.id, label: `${v.name} (${fuelAndTransmission(master, v)})` })) : []),
    [variants, modelChoice, master],
  );
  const fuelOptions = useMemo(() => optionChoices(master.fuels), [master.fuels]);
  const transmissionOptions = useMemo(() => optionChoices(master.transmissions), [master.transmissions]);
  /** "Select vehicle": every master variant as "Hyundai Creta SX (Petrol, Manual)". */
  const quickOptions = useMemo(() => {
    const makeName = new Map(master.makes.map((m) => [m.id, m.name]));
    const model = new Map(master.models.map((m) => [m.id, m]));
    return master.variants.map((v) => {
      const mo = model.get(v.modelId);
      return { value: v.id, label: `${mo ? `${makeName.get(mo.makeId) ?? ""} ${mo.name}` : ""} ${v.name} (${fuelAndTransmission(master, v)})`.trim() };
    });
  }, [master]);
  const [quick, setQuick] = useState("");

  const sv = (name: `vehicle.${keyof CustomerVehicleInput["vehicle"]}`, value: string) =>
    setValue(name, value as never, { shouldDirty: true, shouldValidate: formState.isSubmitted });

  function pickMake(value: string) {
    setMakeChoice(value);
    setModelChoice("");
    setVariantChoice("");
    setQuick("");
    sv("vehicle.make", value && value !== CUSTOM ? (master.makes.find((m) => m.id === value)?.name ?? "") : "");
    sv("vehicle.model", "");
    sv("vehicle.variant", "");
    sv("vehicle.variantId", "");
  }
  function pickModel(value: string) {
    setModelChoice(value);
    setVariantChoice("");
    setQuick("");
    sv("vehicle.model", value && value !== CUSTOM ? (models.find((m) => m.id === value)?.name ?? "") : "");
    sv("vehicle.variant", "");
    sv("vehicle.variantId", "");
  }
  function pickVariant(value: string, modelList = variants) {
    setVariantChoice(value);
    const v = modelList.find((x) => x.id === value);
    sv("vehicle.variant", v?.name ?? "");
    sv("vehicle.variantId", v?.id ?? "");
    if (v) {
      sv("vehicle.fuel", v.fuel);
      sv("vehicle.transmission", v.transmission);
    }
  }
  /** The quick pick fills brand, model, variant, fuel and transmission in one go. */
  function pickQuick(variantId: string) {
    setQuick(variantId);
    const v = master.variants.find((x) => x.id === variantId);
    if (!v) return;
    const mo = master.models.find((m) => m.id === v.modelId)!;
    const mk = master.makes.find((m) => m.id === mo.makeId)!;
    setMakeChoice(mk.id);
    setModelChoice(mo.id);
    sv("vehicle.make", mk.name);
    sv("vehicle.model", mo.name);
    pickVariant(v.id, [v]);
  }
  /** Enter or scan a VIN: fill the brand and year it gives away, if those are still empty. */
  const [vinNote, setVinNote] = useState<string | null>(null);
  function applyVin(vin: string) {
    const { make, year } = decodeVin(vin);
    const filled: string[] = [];
    const mk = make ? master.makes.find((m) => m.name.toLowerCase() === make.toLowerCase()) : undefined;
    if (mk && !makeChoice) {
      pickMake(mk.id);
      filled.push(mk.name);
    }
    if (year && !form.getValues("vehicle.year")) {
      sv("vehicle.year", String(year));
      filled.push(String(year));
    }
    setVinNote(filled.length ? `Filled from the VIN: ${filled.join(", ")}.` : null);
  }

  // ---------- Registration: live duplicate check ----------
  const registration = useWatch({ control, name: "vehicle.registrationNo" }) ?? "";
  const [existing, setExisting] = useState<{ registrationNo: string; make: string; model: string; ownerName: string } | null>(null);
  useEffect(() => {
    if (!isValidRegistration(registration)) return;
    const t = setTimeout(async () => {
      const r = await checkRegistration(registration);
      if (r.ok) setExisting(r.data.existing);
    }, 350);
    return () => clearTimeout(t);
  }, [registration]);
  const duplicateReg = existing && registrationKey(existing.registrationNo) === registrationKey(registration) ? existing : null;

  function submit(values: CustomerVehicleInput, allowDuplicatePhone = false, existingId?: string) {
    startTransition(async () => {
      const r = await createCustomerWithVehicle({ ...values, existingCustomerId: existingId ?? picked?.id ?? "", allowDuplicatePhone });
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      if ("duplicates" in r.data) {
        setDuplicates(r.data.duplicates);
        return;
      }
      if ("existing" in r.data) {
        setExisting(r.data.existing);
        setError("vehicle.registrationNo", { message: "This registration is already in your garage." });
        return;
      }
      toast.success(r.message);
      onSaved(r.data);
    });
  }

  const typeToggle = (
    <div role="radiogroup" aria-label="Customer type" className={segmentedTrack}>
      {(["individual", "business"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={type === t}
          onClick={() => setValue("customer.type", t, { shouldDirty: true })}
          className={cn(segmentedItem, type === t && segmentedItemActive)}
        >
          {t === "individual" ? "Individual" : "Business"}
        </button>
      ))}
    </div>
  );
  const grid = compact ? "grid gap-4 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-2 xl:grid-cols-4";

  const customerSection = (
        <Section
          compact={compact}
          title={vehicleFirst ? "Owner Details" : "Customer Details"}
          description={picked ? "The vehicle is added to this customer." : vehicleFirst ? "Who owns the vehicle. Search an existing customer by name, or enter a new one." : "Search for an existing customer by name, or enter a new one."}
          action={picked ? undefined : typeToggle}
        >
          {picked ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{picked.name}</p>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono">{picked.code}</span> · <span className="tabular-nums">{formatMobile(picked.phone)}</span>
                </p>
              </div>
              {canCreateCustomer && (
                <Button type="button" size="sm" variant="ghost" onClick={() => pickCustomer(null)}>
                  <X />
                  New Customer Instead
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className={grid}>
                <div className="relative">
                  <FormField label="Customer Name" required error={ce.name?.message}>
                    {(p) => (
                      <div className="relative">
                        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          {...p}
                          {...register("customer.name")}
                          onFocus={() => setNameFocused(true)}
                          onBlur={(e) => {
                            void register("customer.name").onBlur(e);
                            setTimeout(() => setNameFocused(false), 150);
                          }}
                          autoComplete="off"
                          placeholder="Full name"
                          className="pl-9"
                        />
                      </div>
                    )}
                  </FormField>
                  {nameFocused && matches && matches.length > 0 && name.trim().length >= 2 && (
                    <div className="absolute inset-x-0 top-full z-20 mt-1 rounded-lg border border-border bg-card p-1 shadow-md">
                      <p className="px-2 py-1 text-xs text-muted-foreground">Existing customers</p>
                      <ul>
                        {matches.map((o) => (
                          <li key={o.id}>
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => pickCustomer(o)}
                              className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left hover:bg-accent"
                            >
                              <span className="truncate text-sm font-medium text-foreground">{o.name}</span>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                <span className="font-mono">{o.code}</span> · <span className="tabular-nums">{formatMobile(o.phone)}</span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
                <FormField label="Phone Number" required error={ce.phone?.message}>
                  {(p) => (
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText>+91</InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput {...p} {...register("customer.phone")} inputMode="tel" autoComplete="off" placeholder="10-digit mobile number" />
                    </InputGroup>
                  )}
                </FormField>
                {sameMobile.length > 0 && (
                  <div role="status" className="flex flex-col gap-2 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text sm:col-span-2">
                    <p>
                      {sameMobile.length === 1 ? "This mobile number belongs to a customer." : "These customers share this mobile number."} Add the vehicle to the right person, or carry on for someone new.
                    </p>
                    {sameMobile.map((o) => (
                      <div key={o.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-foreground">
                          {o.name} <span className="font-mono text-xs text-muted-foreground">{o.code}</span>
                        </span>
                        <Button type="button" size="sm" variant="outline" onClick={() => pickCustomer(o)}>
                          Add Vehicle to {o.name}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                <FormField label="WhatsApp Number" error={ce.whatsapp?.message} help={whatsappSame ? "Same as the phone number. Untick to enter another." : undefined}>
                  {(p) => (
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText>+91</InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput
                        {...p}
                        {...register("customer.whatsapp")}
                        {...(whatsappSame ? { value: phone ?? "", readOnly: true } : {})}
                        inputMode="tel"
                        autoComplete="off"
                        placeholder="Enter WhatsApp number"
                      />
                      <InputGroupAddon align="inline-end">
                        <Controller
                          control={control}
                          name="customer.whatsappSame"
                          render={({ field }) => <Checkbox aria-label="WhatsApp number is the same as the phone number" checked={Boolean(field.value)} onCheckedChange={(v) => field.onChange(Boolean(v))} />}
                        />
                      </InputGroupAddon>
                    </InputGroup>
                  )}
                </FormField>
                <FormField label="Email" error={ce.email?.message}>
                  {(p) => <Input {...p} {...register("customer.email")} type="email" autoComplete="off" placeholder="name@email.com" />}
                </FormField>
                {type === "business" && (
                  <>
                    <FormField label="Company Name" required error={ce.companyName?.message}>
                      {(p) => <Input {...p} {...register("customer.companyName")} autoComplete="off" placeholder="Shree Logistics Pvt Ltd" />}
                    </FormField>
                    <FormField label="GSTIN" error={ce.gstin?.message} help="Printed on their tax invoices.">
                      {(p) => <Input {...p} {...register("customer.gstin")} className="font-mono uppercase placeholder:normal-case placeholder:font-sans" maxLength={15} autoComplete="off" placeholder="08ABCDE1234F1Z5" />}
                    </FormField>
                  </>
                )}
                <FormField label="Date of Birth" error={ce.dateOfBirth?.message}>
                  {(p) => <FormDatePicker {...p} control={control} name="customer.dateOfBirth" fromYear={1940} />}
                </FormField>
                <FormField label="Gender" error={ce.gender?.message}>
                  {(p) => (
                    <Controller control={control} name="customer.gender" render={({ field }) => <SelectInput {...p} value={field.value ?? ""} onChange={field.onChange} options={GENDER_OPTIONS} placeholder="Select" />} />
                  )}
                </FormField>
                <FormField label="Preferred Communication" error={ce.preferredChannel?.message}>
                  {(p) => (
                    <Controller control={control} name="customer.preferredChannel" render={({ field }) => <SelectInput {...p} value={field.value} onChange={field.onChange} options={CHANNEL_OPTIONS} />} />
                  )}
                </FormField>
                <FormField label="Address" error={ce.addressLine1?.message}>
                  {(p) => <Input {...p} {...register("customer.addressLine1")} autoComplete="off" placeholder="House no., street, area" />}
                </FormField>
                <FormField label="State" required error={ce.stateId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="customer.stateId"
                      render={({ field }) => (
                        <ComboboxInput
                          {...p}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(v) => {
                            field.onChange(v);
                            setValue("customer.cityId", "", { shouldDirty: true });
                          }}
                          options={stateOptions}
                          placeholder="Select state"
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="City" required error={ce.cityId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="customer.cityId"
                      render={({ field }) => (
                        <ComboboxInput
                          {...p}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={field.onChange}
                          options={cityOptions}
                          disabled={!stateId}
                          placeholder={stateId ? "Select city" : "Select state first"}
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="PIN Code" required error={ce.pincode?.message}>
                  {(p) => <Input {...p} {...register("customer.pincode")} inputMode="numeric" maxLength={6} autoComplete="off" placeholder="Enter PIN code" className="tabular-nums" />}
                </FormField>
              </div>
            </>
          )}
        </Section>
  );

  const vehicleSection = (
        <Section compact={compact} title="Vehicle Information" description="Scan or enter the VIN, pick the model, or fill the details in yourself.">
          <div className={compact ? "grid gap-4" : "grid gap-4 sm:grid-cols-2"}>
            <FormField label="VIN" error={ve.vin?.message} help={vinNote ?? "Fills the brand and year when it can."}>
              {(p) => (
                <InputGroup>
                  <InputGroupInput
                    {...p}
                    {...register("vehicle.vin", { onBlur: (e) => applyVin(e.target.value) })}
                    className="font-mono uppercase placeholder:normal-case placeholder:font-sans"
                    maxLength={17}
                    autoComplete="off"
                    placeholder="Enter or scan VIN to auto-fill"
                  />
                  <InputGroupAddon align="inline-end">
                    <ScanVinButton
                      onScan={(vin) => {
                        setValue("vehicle.vin", vin, { shouldDirty: true });
                        applyVin(vin);
                      }}
                    />
                  </InputGroupAddon>
                </InputGroup>
              )}
            </FormField>
            <FormField label="Select Vehicle" help="Fills brand, model, variant, fuel and transmission.">
              {(p) => <ComboboxInput {...p} value={quick} onChange={pickQuick} options={quickOptions} placeholder="Search make, model or variant" emptyText="Not in the list. Enter the details below." />}
            </FormField>
          </div>

          <div className="flex items-center gap-3" aria-hidden>
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Or enter details manually</span>
            <span className="h-px flex-1 bg-border" />
          </div>

          <div className={grid}>
            <div>
              <FormField label="Registration Number" required error={ve.registrationNo?.message}>
                {(p) => (
                  <Input
                    {...p}
                    {...register("vehicle.registrationNo", {
                      onBlur: (e) => {
                        const v = e.target.value;
                        if (isValidRegistration(v)) setValue("vehicle.registrationNo", formatRegistration(v));
                      },
                    })}
                    className="font-mono uppercase placeholder:normal-case placeholder:font-sans"
                    autoComplete="off"
                    placeholder="e.g. RJ14-UF-9666"
                  />
                )}
              </FormField>
              {duplicateReg && (
                <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-xs text-warning-text">
                  <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    Already in your garage: {duplicateReg.make} {duplicateReg.model}, owned by {duplicateReg.ownerName}.
                  </span>
                </p>
              )}
            </div>
            <FormField label="Brand / Make" required error={ve.make?.message}>
              {(p) => <ComboboxInput {...p} value={makeChoice} onChange={pickMake} options={makeOptions} placeholder="Select brand" />}
            </FormField>
            <FormField label="Model" required error={ve.model?.message}>
              {(p) => <ComboboxInput {...p} value={modelChoice} onChange={pickModel} options={modelOptions} disabled={!makeChoice} placeholder={makeChoice ? "Select model" : "Select brand first"} />}
            </FormField>
            <FormField label="Variant" error={ve.variant?.message}>
              {(p) =>
                modelChoice === CUSTOM || makeChoice === CUSTOM ? (
                  <Input {...p} {...register("vehicle.variant")} autoComplete="off" placeholder="e.g. VXi AMT" />
                ) : (
                  <ComboboxInput {...p} value={variantChoice} onChange={(v) => pickVariant(v)} options={variantOptions} disabled={!modelChoice} placeholder={modelChoice ? "Select variant" : "Select model first"} />
                )
              }
            </FormField>
            {makeChoice === CUSTOM && (
              <FormField label="Brand Name" required error={ve.make?.message}>
                {(p) => <Input {...p} {...register("vehicle.make")} autoComplete="off" placeholder="e.g. Force Motors" />}
              </FormField>
            )}
            {(makeChoice === CUSTOM || modelChoice === CUSTOM) && (
              <FormField label="Model Name" required error={ve.model?.message}>
                {(p) => <Input {...p} {...register("vehicle.model")} autoComplete="off" placeholder="e.g. Gurkha" />}
              </FormField>
            )}
            <FormField label="Fuel Type" required error={ve.fuel?.message}>
              {(p) => <Controller control={control} name="vehicle.fuel" render={({ field }) => <SelectInput {...p} value={field.value ?? ""} onChange={field.onChange} options={fuelOptions} placeholder="Select fuel" />} />}
            </FormField>
            <FormField label="Engine Number" error={ve.engineNo?.message}>
              {(p) => <Input {...p} {...register("vehicle.engineNo")} className="font-mono uppercase placeholder:normal-case placeholder:font-sans" maxLength={30} autoComplete="off" placeholder="Enter engine number" />}
            </FormField>
            <FormField label="Transmission" error={ve.transmission?.message}>
              {(p) => (
                <Controller control={control} name="vehicle.transmission" render={({ field }) => <SelectInput {...p} value={field.value ?? ""} onChange={field.onChange} options={transmissionOptions} placeholder="Select transmission" />} />
              )}
            </FormField>
            <FormField label="Colour" error={ve.colour?.message}>
              {(p) => <Input {...p} {...register("vehicle.colour")} autoComplete="off" placeholder="e.g. Silver" />}
            </FormField>
            <FormField label="Year" error={ve.year?.message}>
              {(p) => <Input {...p} {...register("vehicle.year")} inputMode="numeric" maxLength={4} autoComplete="off" placeholder="e.g. 2022" className="tabular-nums" />}
            </FormField>
            <FormField label="Odometer" required error={ve.odometerKm?.message} help="Current reading.">
              {(p) => (
                <InputGroup>
                  <InputGroupInput {...p} {...register("vehicle.odometerKm")} inputMode="numeric" autoComplete="off" placeholder="e.g. 42,500" className="tabular-nums" />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>km</InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
              )}
            </FormField>
          </div>
        </Section>
  );

  return (
    <>
      <form id={id} method="post" noValidate onSubmit={handleSubmit((v) => submit(v))} className="flex flex-col gap-4">
        {vehicleFirst ? (
          <>
            {vehicleSection}
            {customerSection}
          </>
        ) : (
          <>
            {customerSection}
            {vehicleSection}
          </>
        )}
        {footer(pending)}
      </form>

      <Dialog open={duplicates !== null} onOpenChange={(o) => !o && setDuplicates(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>This mobile number belongs to a customer</DialogTitle>
            <DialogDescription>
              Add the vehicle to {duplicates && duplicates.length === 1 ? "them" : "the right person"}, so it is listed under their profile. Add a new customer only if someone else shares this number.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            {duplicates?.map((d) => (
              <Button
                key={d.id}
                disabled={pending}
                onClick={() => {
                  setDuplicates(null);
                  void handleSubmit((v) => submit(v, false, d.id))();
                }}
              >
                Add to {d.name} ({d.code})
              </Button>
            ))}
          </div>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Go Back</Button></DialogClose>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                setDuplicates(null);
                void handleSubmit((v) => submit(v, true))();
              }}
            >
              Add as New Customer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
