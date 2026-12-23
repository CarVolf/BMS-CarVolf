"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertTriangle, Search, UserCheck, UserPlus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@bms-carvolf/ui/input-group";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import { Presence } from "@bms-carvolf/ui/presence";
import { FormField } from "@/components/forms/form-field";
import { SelectInput } from "@/components/forms/fields";
import { cn } from "@bms-carvolf/ui/utils";
import { segmentedItem, segmentedItemActive, segmentedTrack } from "@bms-carvolf/ui/segmented";
import { CustomerForm } from "@/features/customers/customer-form";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { searchOwners } from "@bms-carvolf/core/features/vehicles/actions";
import { customerVehicleFormOptions } from "@bms-carvolf/core/features/customers/customer-vehicle-actions";
import type { OwnerOption } from "@bms-carvolf/core/features/vehicles/schemas";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import type { CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import { BROUGHT_BY_LABELS, BROUGHT_BY_RELATIONS, type BroughtByRelation, type Party } from "@bms-carvolf/core/features/job-sheets/create-schema";

const RELATION_OPTIONS = BROUGHT_BY_RELATIONS.map((r) => ({ value: r, label: BROUGHT_BY_LABELS[r] }));

/** The vehicle's owner as a customer option. */
export function ownerOf(v: CheckInVehicleOption): OwnerOption {
  return { id: v.customerId, name: v.customerName, code: "", phone: v.customerPhone };
}

// ---------- Step 2: the customer for this visit ----------

/**
 * Starts on the vehicle's current owner (the usual case). "Change Customer" searches by mobile or
 * name; customers sharing a number are all listed to choose from, never merged.
 */
export function CustomerStep({
  vehicle,
  value,
  onChange,
  canCreateCustomer,
  ownerOnly = false,
  error,
}: {
  vehicle: CheckInVehicleOption;
  value: OwnerOption | null;
  onChange: (c: OwnerOption | null) => void;
  canCreateCustomer: boolean;
  /** For someone who can't look customers up (no Vehicles right): the owner is the customer. */
  ownerOnly?: boolean;
  error?: string;
}) {
  const [adding, setAdding] = useState(false);
  const isOwner = value?.id === vehicle.customerId;

  if (value) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="text-muted-foreground">Customer for this visit:</span>
        <span className="font-medium text-foreground">{isOwner ? "The owner" : value.name}</span>
        {!isOwner && (
          <span className="text-xs text-muted-foreground">
            {value.code && <span className="font-mono">{value.code} · </span>}
            <span className="tabular-nums">{formatMobile(value.phone)}</span>
          </span>
        )}
        {!ownerOnly && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
            {isOwner ? "Different Customer" : "Change"}
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      <CustomerSearch vehicle={vehicle} onPick={onChange} onNew={canCreateCustomer ? () => setAdding(true) : undefined} error={error} />
      <Presence open={adding}>{(o) => <NewCustomerSheet open={o} onOpenChange={setAdding} onCreated={onChange} />}</Presence>
    </>
  );
}

function CustomerSearch({ vehicle, onPick, onNew, error }: { vehicle: CheckInVehicleOption; onPick: (c: OwnerOption) => void; onNew?: () => void; error?: string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<OwnerOption[] | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(() => {
      startTransition(async () => {
        const r = await searchOwners(term);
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
  const phones = new Map<string, number>();
  for (const r of results ?? []) phones.set(r.phone, (phones.get(r.phone) ?? 0) + 1);
  const shared = [...phones.values()].some((n) => n > 1);

  return (
    <div className="flex flex-col gap-2">
      <FormField label="Find Customer" required error={error} help="Mobile number or name. Customers sharing a number are all listed: check the name before choosing.">
        {(p) => (
          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                {...p}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                placeholder="98290 12345 or Ravi Sharma"
                inputMode="search"
                autoComplete="off"
                className="pl-9"
                role="combobox"
                aria-expanded={showResults}
                aria-controls="job-card-customer-results"
              />
            </div>
            <Button type="button" variant="outline" onClick={() => onPick(ownerOf(vehicle))}>
              <UserCheck />
              Use Current Owner
            </Button>
            {onNew && (
              <Button type="button" variant="outline" onClick={onNew}>
                <UserPlus />
                New Customer
              </Button>
            )}
          </div>
        )}
      </FormField>
      {showResults && (
        <div id="job-card-customer-results" className="rounded-md border border-border" aria-live="polite">
          {results.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">{pending ? "Searching…" : onNew ? "No customer matches. Use New Customer." : "No customer matches."}</p>
          ) : (
            <>
              {shared && (
                <p className="flex items-start gap-2 border-b border-border px-3 py-2 text-xs text-warning-text">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  Several customers share this mobile number. Choose the right person by name and customer ID.
                </p>
              )}
              <ul role="listbox" className="max-h-72 overflow-y-auto">
                {results.map((c) => (
                  <li key={c.id} role="option" aria-selected={false} className="border-b border-border last:border-0">
                    <button
                      type="button"
                      onClick={() => onPick(c)}
                      className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-foreground">{c.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          <span className="font-mono">{c.code}</span> · <span className="tabular-nums">{formatMobile(c.phone)}</span>
                        </span>
                      </span>
                      {c.id === vehicle.customerId && <span className="shrink-0 text-xs text-muted-foreground">Current owner</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The garage's own New Customer form (with its duplicate-mobile check), loaded when opened. */
function NewCustomerSheet({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (c: OwnerOption) => void }) {
  const [locations, setLocations] = useState<LocationOptions | null>(null);
  useEffect(() => {
    if (!open || locations) return;
    void customerVehicleFormOptions().then((r) => {
      if (r.ok) setLocations(r.data.locations);
      else {
        toast.error(r.message);
        onOpenChange(false);
      }
    });
  }, [open, locations, onOpenChange]);

  if (!locations) {
    return open ? (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading the customer form">
        <Skeleton className="h-10 w-full" />
      </div>
    ) : null;
  }
  return (
    <CustomerForm
      open={open}
      onOpenChange={onOpenChange}
      locations={locations}
      onCreated={async (created) => {
        // The form returns the ID and code; read back the name and mobile to show.
        const r = await searchOwners(created.code);
        const c = r.ok ? r.data.find((o) => o.id === created.id) : undefined;
        if (c) onCreated(c);
        else toast.error("Customer created. Search for them to continue.");
        onOpenChange(false);
      }}
    />
  );
}

// ---------- Step 3: ownership and who brought the vehicle ----------

export type BroughtByDraft = { name: string; phone: string; relation: BroughtByRelation | ""; authorized: boolean };

/**
 * How the step 2 customer relates to the vehicle. The owner is billed unless the vehicle changes
 * hands; whoever brought it is recorded on the visit and never becomes owner or billed customer.
 */
export function OwnershipStep({
  vehicle,
  customer,
  party,
  onParty,
  broughtBy,
  onBroughtBy,
  confirmed,
  onConfirmed,
  canChangeOwner,
  roomy = false,
  errors,
}: {
  vehicle: CheckInVehicleOption;
  customer: OwnerOption;
  party: Party | "";
  onParty: (p: Party) => void;
  broughtBy: BroughtByDraft;
  onBroughtBy: (b: BroughtByDraft) => void;
  confirmed: boolean;
  onConfirmed: (v: boolean) => void;
  canChangeOwner: boolean;
  /** Let the choices wrap onto a second line. Without it a phone hides the second one (Create Job Card still does). */
  roomy?: boolean;
  errors: { party?: string; name?: string; phone?: string; relation?: string; confirm?: string };
}) {
  const same = customer.id === vehicle.customerId;
  // Owner picked: just "did someone else bring it?". Anyone else: sold to them, or brought for the owner.
  const choices: { value: Party; label: string; disabled?: boolean }[] = same
    ? [
        { value: "same_owner", label: "Owner brought it" },
        { value: "brought_by", label: "Someone else brought it" },
      ]
    : [
        { value: "new_owner", label: `Sold to ${customer.name}`, disabled: !canChangeOwner },
        { value: "brought_by", label: `Brought by ${customer.name}` },
      ];
  const set = (patch: Partial<BroughtByDraft>) => onBroughtBy({ ...broughtBy, ...patch });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div role="radiogroup" aria-label="Who brought the vehicle" className={cn(segmentedTrack, "w-fit max-w-full flex-wrap", roomy && "h-auto")}>
          {choices.map((c) => (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={party === c.value}
              disabled={c.disabled}
              title={c.disabled ? "Changing a vehicle's owner needs the Vehicles edit right." : undefined}
              onClick={() => onParty(c.value)}
              className={cn(segmentedItem, party === c.value && segmentedItemActive, roomy && "h-8", c.disabled && "cursor-not-allowed opacity-50")}
            >
              {c.label}
            </button>
          ))}
        </div>
        {errors.party && (
          <p role="alert" className="text-xs text-destructive">
            {errors.party}
          </p>
        )}
      </div>

      {party === "new_owner" && (
        <div className="flex flex-col gap-1.5 text-sm">
          <label className="flex items-center gap-2 font-medium">
            <Checkbox checked={confirmed} onCheckedChange={(v) => onConfirmed(Boolean(v))} />
            Make {customer.name} the owner of <span className="font-mono">{vehicle.registrationNo}</span>
          </label>
          <p className="text-xs text-muted-foreground">{vehicle.customerName} is kept in the ownership history. Earlier job cards and invoices don&apos;t change.</p>
          {errors.confirm && (
            <p role="alert" className="text-xs text-destructive">
              {errors.confirm}
            </p>
          )}
        </div>
      )}

      {party === "brought_by" && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {same && (
            <>
              <FormField label="Name" required error={errors.name}>
                {(p) => <Input {...p} value={broughtBy.name} onChange={(e) => set({ name: e.target.value })} autoComplete="off" placeholder="Suresh Kumar" maxLength={120} />}
              </FormField>
              <FormField label="Mobile Number" required error={errors.phone}>
                {(p) => (
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>+91</InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput {...p} value={broughtBy.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" autoComplete="off" placeholder="98290 12345" />
                  </InputGroup>
                )}
              </FormField>
            </>
          )}
          <FormField label="Relationship With Owner" required error={errors.relation}>
            {(p) => <SelectInput {...p} value={broughtBy.relation} onChange={(v) => set({ relation: v as BroughtByRelation })} options={RELATION_OPTIONS} placeholder="Select" />}
          </FormField>
          <div className="flex items-end pb-2.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox checked={broughtBy.authorized} onCheckedChange={(v) => set({ authorized: Boolean(v) })} />
              Authorised by owner
            </label>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-4">{vehicle.customerName} stays the owner and is billed.</p>
        </div>
      )}
    </div>
  );
}

// ---------- Both steps together, for the forms that open a visit ----------

const NO_BROUGHT_BY: BroughtByDraft = { name: "", phone: "", relation: "", authorized: false };

type PartyFields = {
  party?: Party;
  partyCustomerId?: string;
  broughtByName?: string;
  broughtByPhone?: string;
  broughtByRelation?: BroughtByRelation | "";
  broughtByAuthorized?: boolean;
};

export type VisitPartyState = ReturnType<typeof useVisitParty>;

/** The customer and ownership steps of Create Job Card and New Claim. They live outside the form's own fields. */
export function useVisitParty(prefill: CheckInVehicleOption | null) {
  // The vehicle's owner is the starting customer; the advisor changes it if needed.
  const [customer, setCustomer] = useState<OwnerOption | null>(prefill ? ownerOf(prefill) : null);
  const [party, setParty] = useState<Party | "">(prefill ? "same_owner" : "");
  const [broughtBy, setBroughtBy] = useState<BroughtByDraft>(NO_BROUGHT_BY);
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<{ customer?: string; party?: string; confirm?: string }>({});

  function chooseCustomer(c: OwnerOption | null, v: CheckInVehicleOption | null) {
    setCustomer(c);
    setBroughtBy(NO_BROUGHT_BY);
    setConfirmed(false);
    setErrors({});
    // The owner defaults to Same Owner; anyone else has to be chosen as New Owner or Brought By.
    setParty(c && v && c.id === v.customerId ? "same_owner" : "");
  }

  function chooseParty(p: Party) {
    setParty(p);
    setConfirmed(false);
    setErrors({});
  }

  /** Checks the steps and folds them into the form's values; null when something is missing (and shown). */
  function withParty<T extends PartyFields>(values: T, vehicle: CheckInVehicleOption | null): T | null {
    if (!vehicle) return values; // the vehicle field reports this one
    const errs: typeof errors = {};
    if (!customer) errs.customer = "Choose the customer for this visit.";
    else if (!party) errs.party = `Choose how ${customer.name} is related to ${vehicle.registrationNo}.`;
    else if (party === "new_owner" && !confirmed) errs.confirm = "Tick to confirm the new owner.";
    setErrors(errs);
    if (Object.keys(errs).length || !customer || !party) return null;
    const linked = party === "new_owner" || (party === "brought_by" && customer.id !== vehicle.customerId);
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

  return { customer, party, broughtBy, confirmed, errors, chooseCustomer, chooseParty, setBroughtBy, setConfirmed, withParty };
}

export function VisitParty({
  vehicle,
  state,
  can,
  ownerOnly,
  roomy,
  fieldErrors,
}: {
  vehicle: CheckInVehicleOption;
  state: VisitPartyState;
  can: { createCustomer: boolean; changeOwner: boolean };
  ownerOnly?: boolean;
  roomy?: boolean;
  /** What the server or the form's schema says about these fields. */
  fieldErrors: { party?: string; name?: string; phone?: string; relation?: string };
}) {
  return (
    <>
      <CustomerStep
        vehicle={vehicle}
        value={state.customer}
        onChange={(c) => state.chooseCustomer(c, vehicle)}
        canCreateCustomer={can.createCustomer}
        ownerOnly={ownerOnly}
        error={state.errors.customer}
      />
      {state.customer && (
        <OwnershipStep
          vehicle={vehicle}
          customer={state.customer}
          party={state.party}
          onParty={state.chooseParty}
          broughtBy={state.broughtBy}
          onBroughtBy={state.setBroughtBy}
          confirmed={state.confirmed}
          onConfirmed={state.setConfirmed}
          canChangeOwner={can.changeOwner}
          roomy={roomy}
          errors={{ ...fieldErrors, party: state.errors.party ?? fieldErrors.party, confirm: state.errors.confirm }}
        />
      )}
    </>
  );
}
