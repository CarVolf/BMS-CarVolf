"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Check, Plus, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { Switch } from "@bms-carvolf/ui/switch";
import { DetailList } from "@/components/layout/detail-list";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ComboboxInput, FormSelect } from "@/components/forms/fields";
import { gstinChecksumValid } from "@bms-carvolf/core/lib/validation";
import { cn } from "@bms-carvolf/ui/utils";
import { DEFAULT_PRODUCTS, isProductKey, PRODUCT_LINES_REMOVABLE, productDef, RELEASED_PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import { BILLING_CYCLES, CYCLE_LABELS, planLimitsText, yearlySavingPercent, type BillingCycle } from "@bms-carvolf/core/features/subscription/rules";
import { createGarageAction, type InviteLink } from "@bms-carvolf/core/features/platform/garages/actions";
import { InviteLinkList, planPriceText } from "./garage-dialogs";
import { GARAGE_TYPE_LABELS, GARAGE_TYPES, provisionSchema, ROLE_OPTIONS, WIZARD_STEPS, type ProvisionInput } from "@bms-carvolf/core/features/platform/garages/schemas";
import type { ConsolePlan, WizardServiceOptions } from "@bms-carvolf/core/features/platform/garages/queries";

type Props = { plans: ConsolePlan[]; services: WizardServiceOptions; locations: LocationOptions; superAdmin: boolean };
type StepKey = (typeof WIZARD_STEPS)[number]["key"];

const TYPE_OPTIONS = GARAGE_TYPES.map((t) => ({ value: t, label: GARAGE_TYPE_LABELS[t] }));
const ROLE_LABEL = Object.fromEntries(ROLE_OPTIONS.map((r) => [r.value, r.label]));

function stepOf(field: string): number {
  const key = field.split(".")[0];
  const i = WIZARD_STEPS.findIndex((s) => s.key === key);
  return i < 0 ? 0 : i;
}

export function GarageWizard({ plans, services, locations, superAdmin }: Props) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; name: string; code: string; invites: InviteLink[] } | null>(null);

  const firstPlan = plans.find((p) => p.code === "professional") ?? plans[0];
  /** Every category the plan offers: a new garage starts with all of them ticked. */
  const planCategoryIds = (id: string) => {
    const ids = new Set(services.byPlan[id] ?? []);
    return [...new Set(services.services.filter((s) => ids.has(s.id)).map((s) => s.categoryId))];
  };
  const form = useForm<ProvisionInput>({
    resolver: zodResolver(provisionSchema, undefined, { raw: true }) as never,
    mode: "onTouched",
    defaultValues: {
      basic: { name: "", code: "", type: "independent", gstin: "", email: "", phone: "", addressLine1: "", addressLine2: "", stateId: "", cityId: "", pincode: "" },
      team: { owner: { name: "", email: "", phone: "" }, members: [] },
      plan: { planId: firstPlan?.id ?? "", cycle: "monthly", startTrial: true, categoryIds: firstPlan ? planCategoryIds(firstPlan.id) : [], products: [...DEFAULT_PRODUCTS] },
      preferences: { requiresApproval: false },
    },
  });
  const { register, control, formState, setError, setValue, getValues, trigger, handleSubmit } = form;
  const errors = formState.errors;
  const members = useFieldArray({ control, name: "team.members" });

  // Once it's created, the guard stays on while the one-time links are on screen: they aren't shown again.
  const unsaved = useUnsavedChanges(
    created ? created.invites.length > 0 : formState.isDirty,
    created
      ? {
          title: "Leave without the links?",
          description: "These set-password links aren't shown again. Copy or send them first, or issue new ones from the garage's Team tab later.",
          keepLabel: "Stay Here",
          discardLabel: "Leave Without Links",
        }
      : undefined,
  );

  const stateId = useWatch({ control, name: "basic.stateId" });
  // "Same as garage": the owner's email and mobile follow the garage's while ticked.
  const [ownerSameAsGarage, setOwnerSameAsGarage] = useState(false);
  const garageEmail = useWatch({ control, name: "basic.email" });
  const garagePhone = useWatch({ control, name: "basic.phone" });
  const copyGarageContact = (email: string, phone: string) => {
    const opts = { shouldDirty: true, shouldValidate: formState.isSubmitted || Boolean(formState.touchedFields.team?.owner) };
    setValue("team.owner.email", email, opts);
    setValue("team.owner.phone", phone, opts);
  };
  useEffect(() => {
    if (ownerSameAsGarage) copyGarageContact(garageEmail ?? "", garagePhone ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- copy only when the garage's contact or the tick changes
  }, [ownerSameAsGarage, garageEmail, garagePhone]);
  const planId = useWatch({ control, name: "plan.planId" });
  const cycle = useWatch({ control, name: "plan.cycle" }) as BillingCycle;
  const stateOptions = useMemo(() => locations.states.map((s) => ({ value: s.id, label: s.name })), [locations.states]);
  const cityOptions = useMemo(() => locations.cities.filter((c) => c.stateId === stateId).map((c) => ({ value: c.id, label: c.name })), [locations.cities, stateId]);
  const selectedPlan = plans.find((p) => p.id === planId);
  const offered = useMemo(() => new Set(services.byPlan[planId] ?? []), [services.byPlan, planId]);
  const categories = useMemo(() => {
    const out = new Map<string, { name: string; list: WizardServiceOptions["services"] }>();
    for (const s of services.services) {
      if (!offered.has(s.id)) continue;
      const c = out.get(s.categoryId) ?? { name: s.category, list: [] };
      c.list.push(s);
      out.set(s.categoryId, c);
    }
    return [...out.entries()].map(([id, c]) => ({ id, ...c }));
  }, [services.services, offered]);
  const categoryIds = useWatch({ control, name: "plan.categoryIds" }) ?? [];
  const products = (useWatch({ control, name: "plan.products" }) ?? []).filter(isProductKey);
  const tickedCategories = categories.filter((c) => categoryIds.includes(c.id));
  const tickedServiceCount = tickedCategories.reduce((n, c) => n + c.list.length, 0);

  /** Client-side checks the schema can't do alone (GSTIN state prefix needs the state list). */
  function extraChecks(key: StepKey): boolean {
    if (key === "plan" && categories.length > 0 && tickedCategories.length === 0) {
      setError("plan.categoryIds", { message: "Tick at least one service category." });
      return false;
    }
    if (key !== "basic") return true;
    const { gstin, stateId: sid } = getValues("basic");
    const st = locations.states.find((s) => s.id === sid);
    const g = (gstin ?? "").trim().toUpperCase();
    if (st && g && gstinChecksumValid(g) && g.slice(0, 2) !== st.gstCode) {
      setError("basic.gstin", { message: `This GSTIN is registered in another state. GSTINs in ${st.name} start with ${st.gstCode}.` });
      return false;
    }
    return true;
  }

  async function next() {
    const key = WIZARD_STEPS[step]!.key;
    if (key !== "review") {
      const ok = await trigger(key as FieldPath<ProvisionInput>);
      if (!ok || !extraChecks(key)) return;
    }
    setStep((s) => Math.min(s + 1, WIZARD_STEPS.length - 1));
  }

  function submit(values: ProvisionInput) {
    setFormError(null);
    startTransition(async () => {
      const r = await createGarageAction(values);
      if (!r.ok) {
        const entries = Object.entries(r.fieldErrors ?? {});
        for (const [field, messages] of entries) setError(field as FieldPath<ProvisionInput>, { message: messages[0] });
        if (entries.length) setStep(Math.min(...entries.map(([f]) => stepOf(f))));
        setFormError(r.message);
        return;
      }
      setCreated({ id: r.data.garageId, name: r.data.name, code: r.data.code, invites: r.data.invites });
    });
  }

  function pickPlan(id: string) {
    setValue("plan.planId", id, { shouldDirty: true, shouldValidate: true });
    setValue("plan.categoryIds", planCategoryIds(id), { shouldDirty: true });
  }

  /** Only a Super Admin changes the lines, and a default one can't be left out while the gate is closed. */
  const productLocked = (key: ProductKey) => !superAdmin || (DEFAULT_PRODUCTS.includes(key) && !PRODUCT_LINES_REMOVABLE);

  function tickProduct(key: ProductKey, on: boolean) {
    setValue("plan.products", RELEASED_PRODUCTS.filter((k) => (k === key ? on : products.includes(k))), { shouldDirty: true, shouldValidate: true });
  }

  function tickCategories(ids: string[], on: boolean) {
    const current = new Set(getValues("plan.categoryIds") ?? []);
    for (const id of ids) {
      if (on) current.add(id);
      else current.delete(id);
    }
    setValue("plan.categoryIds", [...current], { shouldDirty: true, shouldValidate: formState.isSubmitted });
  }

  // Created: the one-time links are shown inline (not in a dismissible dialog) until the admin
  // moves on. Leaving drops them from memory; a new link can be issued from the Team tab.
  if (created) {
    return (
      <Card className="flex max-w-[720px] flex-col gap-5 p-6">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {created.name} created as <span className="font-mono">{created.code}</span>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Each person is emailed their own link. You can also send it yourself. Links work once and expire in 72 hours.</p>
        </div>
        {created.invites.length > 0 ? <InviteLinkList invites={created.invites} /> : <p className="text-sm text-muted-foreground">No logins to send.</p>}
        <p className="text-xs text-muted-foreground">These links aren&apos;t shown again. Issue a new one from the garage&apos;s Team tab if one is lost.</p>
        <div className="flex justify-end">
          <Button
            onClick={() => {
              const id = created.id;
              setCreated(null);
              form.reset();
              router.push(`/admin/garages/${id}`);
            }}
          >
            Go to Garage
          </Button>
        </div>
        {unsaved.dialog}
      </Card>
    );
  }

  const v = getValues();
  const stateName = locations.states.find((s) => s.id === v.basic.stateId)?.name;
  const cityName = locations.cities.find((c) => c.id === v.basic.cityId)?.name;

  return (
    <div className="flex max-w-[720px] flex-col gap-6">
      <ol className="flex flex-wrap gap-2" aria-label="Steps">
        {WIZARD_STEPS.map((s, i) => (
          <li key={s.key}>
            <button
              type="button"
              disabled={i > step}
              onClick={() => i < step && setStep(i)}
              aria-current={i === step ? "step" : undefined}
              className={cn(
                "flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-medium text-muted-foreground",
                i === step && "bg-card text-foreground border border-border",
                i < step && "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className={cn("flex size-5 items-center justify-center rounded-md text-xs font-medium", i < step ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {i < step ? <Check className="size-3" /> : i + 1}
              </span>
              {s.label}
            </button>
          </li>
        ))}
      </ol>

      <Card className="px-6 py-6">
        <form
          id="garage-wizard"
          method="post"
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            // Enter on an earlier step moves on; only the review step creates the garage.
            if (step < WIZARD_STEPS.length - 1) {
              e.preventDefault();
              void next();
              return;
            }
            void handleSubmit(submit)(e);
          }}
        >
          {step === 0 && (
            <>
              <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
                <FormField label="Garage Name" required error={errors.basic?.name?.message}>
                  {(p) => <Input {...p} {...register("basic.name")} placeholder="Shree Ganesh Motors" autoComplete="off" />}
                </FormField>
                <FormField label="Garage Code" error={errors.basic?.code?.message} help="Leave empty for the next CVG number.">
                  {(p) => <Input {...p} {...register("basic.code")} className="font-mono uppercase" maxLength={16} placeholder="CVG012" />}
                </FormField>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Garage Type" required error={errors.basic?.type?.message}>
                  {(p) => <FormSelect {...p} control={control} name="basic.type" options={TYPE_OPTIONS} />}
                </FormField>
                <FormField label="GSTIN" error={errors.basic?.gstin?.message} help="Printed on tax invoices. Checked against the state.">
                  {(p) => <Input {...p} {...register("basic.gstin")} className="font-mono uppercase" maxLength={15} placeholder="08ABCDE1234F1Z5" />}
                </FormField>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Phone" required error={errors.basic?.phone?.message}>
                  {(p) => <Input {...p} {...register("basic.phone")} inputMode="tel" placeholder="0141 2345678" />}
                </FormField>
                <FormField label="Email" required error={errors.basic?.email?.message}>
                  {(p) => <Input {...p} {...register("basic.email")} type="email" autoComplete="off" />}
                </FormField>
              </div>
              <FormField label="Address" required error={errors.basic?.addressLine1?.message}>
                {(p) => <Input {...p} {...register("basic.addressLine1")} placeholder="Plot 14, Tonk Road" />}
              </FormField>
              <Input aria-label="Address line 2" {...register("basic.addressLine2")} placeholder="Area, landmark" />
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField label="State" required error={errors.basic?.stateId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="basic.stateId"
                      render={({ field }) => (
                        <ComboboxInput
                          {...p}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(val) => {
                            field.onChange(val);
                            setValue("basic.cityId", "");
                          }}
                          options={stateOptions}
                          placeholder="Search states"
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="City" error={errors.basic?.cityId?.message}>
                  {(p) => (
                    <Controller
                      control={control}
                      name="basic.cityId"
                      render={({ field }) => (
                        <ComboboxInput {...p} value={field.value} onBlur={field.onBlur} onChange={field.onChange} options={cityOptions} disabled={!stateId} placeholder={stateId ? "Search cities" : "Choose a state first"} />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="PIN Code" error={errors.basic?.pincode?.message}>
                  {(p) => <Input {...p} {...register("basic.pincode")} inputMode="numeric" maxLength={6} />}
                </FormField>
              </div>
              <p className="text-sm text-muted-foreground">The garage adds its logo from Garage Profile.</p>
            </>
          )}

          {step === 1 && (
            <>
              <div>
                <h2 className="text-sm font-medium text-foreground">Owner</h2>
                <p className="text-sm text-muted-foreground">Gets the Garage Admin role. The email becomes their sign-in ID.</p>
              </div>
              <FormField label="Owner Name" required error={errors.team?.owner?.name?.message}>
                {(p) => <Input {...p} {...register("team.owner.name")} autoComplete="off" />}
              </FormField>
              <label className="flex items-start gap-2 text-sm text-foreground">
                <Checkbox
                  className="mt-0.5"
                  checked={ownerSameAsGarage}
                  onCheckedChange={(v) => {
                    const on = Boolean(v);
                    setOwnerSameAsGarage(on);
                    if (!on) copyGarageContact("", "");
                  }}
                />
                <span>
                  <span className="font-medium">Same as garage</span>
                  <span className="block text-muted-foreground">Use the garage&apos;s email and phone for the owner.</span>
                </span>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Email" required error={errors.team?.owner?.email?.message}>
                  {(p) => <Input {...p} {...register("team.owner.email")} type="email" autoComplete="off" readOnly={ownerSameAsGarage} />}
                </FormField>
                <FormField label="Mobile" required error={errors.team?.owner?.phone?.message}>
                  {(p) => <Input {...p} {...register("team.owner.phone")} inputMode="tel" placeholder="98290 12345" readOnly={ownerSameAsGarage} />}
                </FormField>
              </div>

              <div className="flex items-end justify-between gap-4 border-t border-border pt-5">
                <div>
                  <h2 className="text-sm font-medium text-foreground">Team</h2>
                  <p className="text-sm text-muted-foreground">Optional. People with an email get a login link; others are added as staff without one.</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => members.append({ name: "", email: "", phone: "", roleKey: "cco" })}>
                  <Plus />
                  Add Member
                </Button>
              </div>
              {errors.team?.members?.message && <p className="text-sm text-destructive">{errors.team.members.message}</p>}
              {members.fields.map((f, i) => (
                <div key={f.id} className="grid gap-3 rounded-md bg-background p-3 sm:grid-cols-2">
                  <FormField label="Name" required error={errors.team?.members?.[i]?.name?.message}>
                    {(p) => <Input {...p} {...register(`team.members.${i}.name`)} autoComplete="off" />}
                  </FormField>
                  <FormField label="Role" required error={errors.team?.members?.[i]?.roleKey?.message}>
                    {(p) => <FormSelect {...p} control={control} name={`team.members.${i}.roleKey`} options={ROLE_OPTIONS} />}
                  </FormField>
                  <FormField label="Email" error={errors.team?.members?.[i]?.email?.message}>
                    {(p) => <Input {...p} {...register(`team.members.${i}.email`)} type="email" autoComplete="off" />}
                  </FormField>
                  <FormField label="Mobile" error={errors.team?.members?.[i]?.phone?.message}>
                    {(p) => (
                      <div className="flex gap-2">
                        <Input {...p} {...register(`team.members.${i}.phone`)} inputMode="tel" />
                        <Button type="button" variant="ghost" size="icon" aria-label={`Remove member ${i + 1}`} onClick={() => members.remove(i)}>
                          <Trash2 />
                        </Button>
                      </div>
                    )}
                  </FormField>
                </div>
              ))}
            </>
          )}

          {step === 2 && (
            <>
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-sm font-medium text-foreground">Plan</h2>
                  {errors.plan?.planId?.message && <p className="text-sm text-destructive">{errors.plan.planId.message}</p>}
                </div>
                <div className="w-44">
                  <FormSelect aria-label="Billing cycle" control={control} name="plan.cycle" options={BILLING_CYCLES.map((c) => ({ value: c, label: CYCLE_LABELS[c] }))} />
                </div>
              </div>
              <div role="radiogroup" aria-label="Plan" className="grid gap-3 sm:grid-cols-2">
                {plans.map((p) => {
                  const active = p.id === planId;
                  const saving = cycle === "yearly" ? yearlySavingPercent(p) : null;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => pickPlan(p.id)}
                      className={cn(
                        "flex flex-col gap-1 rounded-md border border-border p-4 text-left hover:bg-accent",
                        active && "border-ring bg-info-subtle",
                      )}
                    >
                      <span className="text-sm font-medium text-foreground">
                        {p.name}
                        {!p.isPublic && <span className="text-sm text-muted-foreground"> · private</span>}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {planPriceText(p, cycle)}
                        {saving ? ` · saves ${saving}%` : ""}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {planLimitsText(p)}
                      </span>
                    </button>
                  );
                })}
              </div>
              {selectedPlan && selectedPlan.trialDays > 0 && (
                <Controller
                  control={control}
                  name="plan.startTrial"
                  render={({ field }) => (
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(Boolean(c))} />
                      Start with a {selectedPlan.trialDays}-day free trial
                    </label>
                  )}
                />
              )}

              <fieldset className="flex flex-col gap-3 border-t border-border pt-5">
                <legend className="sr-only">Product lines</legend>
                <div>
                  <h2 className="text-sm font-medium text-foreground">Product Lines</h2>
                  <p className="text-sm text-muted-foreground">
                    {RELEASED_PRODUCTS.every(productLocked) ? "Every new garage starts with these. " : ""}The plan still decides which of their screens the garage gets.
                  </p>
                  {errors.plan?.products?.message && <p className="text-sm text-destructive">{errors.plan.products.message}</p>}
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {RELEASED_PRODUCTS.map((key) => (
                    <label key={key} className="flex items-center gap-2 text-sm text-foreground">
                      <Checkbox checked={products.includes(key)} disabled={productLocked(key)} onCheckedChange={(on) => tickProduct(key, Boolean(on))} />
                      {productDef(key).label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-5">
                <div>
                  <h2 className="text-sm font-medium text-foreground">Services Offered</h2>
                  <p className="text-sm text-muted-foreground">
                    {tickedCategories.length} of {categories.length} categories ({tickedServiceCount} {tickedServiceCount === 1 ? "service" : "services"}). Every service in a ticked category goes into the garage&apos;s catalogue at Service Master prices. Unticked categories stay out, including services added to them later.
                  </p>
                  {errors.plan?.categoryIds?.message && <p className="text-sm text-destructive">{errors.plan.categoryIds.message}</p>}
                </div>
                {categories.length > 0 && (
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => tickCategories(categories.map((c) => c.id), true)}>
                      Select All
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => tickCategories(categories.map((c) => c.id), false)}>
                      Clear
                    </Button>
                  </div>
                )}
              </div>
              {categories.length === 0 ? (
                <p className="text-sm text-muted-foreground">No active master services for this plan. Add them in Service Master.</p>
              ) : (
                <div className="grid max-h-96 gap-2 overflow-y-auto rounded-md border border-border p-4 sm:grid-cols-2">
                  {categories.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-sm text-foreground">
                      <Checkbox checked={categoryIds.includes(c.id)} onCheckedChange={(on) => tickCategories([c.id], Boolean(on))} />
                      <span className="min-w-0 truncate">{c.name}</span>
                      <span className="ml-auto tabular-nums text-muted-foreground">
                        {c.list.length} {c.list.length === 1 ? "service" : "services"}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <Controller
                control={control}
                name="preferences.requiresApproval"
                render={({ field }) => (
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-foreground">Require Approval</p>
                      <p className="text-sm text-muted-foreground">The garage starts as Pending Approval and nobody can use it until someone approves it here.</p>
                    </div>
                    <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Require approval" />
                  </div>
                )}
              />
            </>
          )}

          {step === 4 && (
            <div className="flex flex-col gap-4">
              <ReviewSection title="Basic Info" onEdit={() => setStep(0)}>
                <DetailList
                  items={[
                    ["Garage", v.basic.name],
                    ["Code", <span key="c" className="font-mono">{v.basic.code?.toUpperCase() || "Next CVG number"}</span>],
                    ["Type", GARAGE_TYPE_LABELS[v.basic.type as keyof typeof GARAGE_TYPE_LABELS]],
                    ["GSTIN", v.basic.gstin ? <span key="g" className="font-mono">{v.basic.gstin.toUpperCase()}</span> : null],
                    ["Phone", v.basic.phone],
                    ["Email", v.basic.email],
                    ["Address", [v.basic.addressLine1, v.basic.addressLine2, cityName, stateName, v.basic.pincode].filter(Boolean).join(", ")],
                  ]}
                />
              </ReviewSection>
              <ReviewSection title="Owner & Team" onEdit={() => setStep(1)}>
                <DetailList
                  items={[
                    ["Owner", `${v.team.owner.name} · ${v.team.owner.email}`],
                    ["Mobile", v.team.owner.phone],
                    ...v.team.members.map(
                      (m, i) => [`Member ${i + 1}`, `${m.name} · ${ROLE_LABEL[m.roleKey] ?? m.roleKey}${m.email ? ` · ${m.email}` : " · no login"}`] as [string, string],
                    ),
                  ]}
                />
              </ReviewSection>
              <ReviewSection title="Plan & Cycle" onEdit={() => setStep(2)}>
                <DetailList
                  items={[
                    ["Plan", selectedPlan?.name],
                    ["Price", selectedPlan ? planPriceText(selectedPlan, cycle) : null],
                    ["Start", selectedPlan && v.plan.startTrial && selectedPlan.trialDays > 0 ? `${selectedPlan.trialDays}-day trial` : "Paid from today"],
                    ["Product Lines", products.map((k) => productDef(k).label).join(", ")],
                    ["Services", `${tickedCategories.length} of ${categories.length} categories, ${tickedServiceCount} ${tickedServiceCount === 1 ? "service" : "services"}`],
                  ]}
                />
              </ReviewSection>
              <ReviewSection title="Preferences" onEdit={() => setStep(3)}>
                <DetailList items={[["Initial Status", v.preferences.requiresApproval ? "Pending Approval" : selectedPlan && v.plan.startTrial && selectedPlan.trialDays > 0 ? "Trial" : "Active"]]} />
              </ReviewSection>
            </div>
          )}

          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
        </form>
      </Card>

      <div className="flex items-center justify-between gap-2">
        {step === 0 ? (
          <Button variant="ghost" asChild><Link href="/admin/garages">Cancel</Link></Button>
        ) : (
          <Button variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={pending}>
            Back
          </Button>
        )}
        {/* Distinct keys: if React reused the Continue node as the submit button, the click that
            reaches Review would finish as a form submit and create the garage unreviewed. */}
        {step < WIZARD_STEPS.length - 1 ? (
          <Button key="continue" type="button" onClick={next}>
            Continue
          </Button>
        ) : (
          <Button key="create" type="submit" form="garage-wizard" disabled={pending}>
            Create Garage
          </Button>
        )}
      </div>
      {unsaved.dialog}
    </div>
  );
}

function ReviewSection({ title, onEdit, children }: { title: string; onEdit: () => void; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        <Button type="button" variant="link" size="sm" onClick={onEdit}>
          Edit
        </Button>
      </div>
      {children}
    </section>
  );
}
