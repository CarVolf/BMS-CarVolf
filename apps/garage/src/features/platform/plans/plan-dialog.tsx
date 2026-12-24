"use client";

import { useMemo, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { formatINR } from "@bms-carvolf/utils/format";
import { FormField } from "@/components/forms/form-field";
import { SelectInput } from "@/components/forms/fields";
import { PresenceFor, useKept } from "@bms-carvolf/ui/presence-for";
import { savePlanAction } from "@bms-carvolf/core/features/platform/plans/actions";
import { ADDON_UNIT_LABELS, discountedYearlyInput, inputToPaise, matchingYearlyDiscount, paiseToInput, planFormSchema, YEARLY_DISCOUNTS, type PlanInput } from "@bms-carvolf/core/features/platform/plans/schemas";
import { BILLING_CYCLES, CYCLE_LABELS, cycleOption, PAID_CYCLES } from "@bms-carvolf/core/features/subscription/rules";
import type { PlanRow } from "@bms-carvolf/core/features/platform/plans/queries";

export type EditablePlan = Pick<
  PlanRow,
  "id" | "code" | "name" | "description" | "billingCycle" | "priceMonthly" | "priceYearly" | "maxBranches" | "maxStaff" | "maxVehiclesPerMonth" | "trialDays" | "sortOrder" | "isPopular" | "isPublic" | "isActive" | "everUsed" | "addonIds"
>;

/** An add-on a plan can offer, for the Add-ons checkboxes. */
export type PlanAddonOption = { id: string; name: string; unit: string; price: number; isActive: boolean };

const num = (v: number | null) => (v == null ? "" : String(v));

const CYCLE_OPTIONS = BILLING_CYCLES.map(cycleOption);
/** For a plan still sold on both: that choice sits before Infinite, which is always last. */
const OLDER_PLAN_OPTIONS = [...PAID_CYCLES.map(cycleOption), { value: "", label: "Monthly and Yearly" }, cycleOption("infinite")];

/** "" = a custom yearly price; otherwise the percent off the monthly price. */
const DISCOUNT_OPTIONS = [
  { value: "", label: "Custom Price" },
  { value: "0", label: "No Discount" },
  ...YEARLY_DISCOUNTS.map((p) => ({ value: String(p), label: `${p}% Off` })),
];

/**
 * Mounts the plan dialog for ?edit=new|<id> (an unknown id opens nothing) and keeps it on
 * screen while it animates out after the param is cleared.
 */
export function PlanDialogHost({ edit, plan, nextSortOrder, addons }: { edit: string | null; plan: EditablePlan | null; nextSortOrder: number; addons: PlanAddonOption[] }) {
  const target = useMemo(() => (edit && (edit === "new" || plan) ? { key: edit, plan } : null), [edit, plan]);
  return <PresenceFor value={target}>{(t, open) => <PlanDialog key={t.key} plan={t.plan} nextSortOrder={nextSortOrder} addons={addons} open={open} />}</PresenceFor>;
}

/** Create (plan null) or edit a plan. Closing clears the param. */
function PlanDialog({ plan, nextSortOrder, addons, open }: { plan: EditablePlan | null; nextSortOrder: number; addons: PlanAddonOption[]; open: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  // Close at once; the URL catches up when the navigation lands.
  const [closing, setClosing] = useState(false);
  const form = useForm<PlanInput>({
    resolver: zodResolver(planFormSchema, undefined, { raw: true }) as never,
    defaultValues: plan
      ? {
          code: plan.code,
          name: plan.name,
          description: plan.description ?? "",
          billingCycle: plan.billingCycle ?? "",
          priceMonthly: paiseToInput(plan.priceMonthly),
          priceYearly: paiseToInput(plan.priceYearly),
          maxBranches: num(plan.maxBranches),
          maxStaff: num(plan.maxStaff),
          maxVehiclesPerMonth: num(plan.maxVehiclesPerMonth),
          trialDays: String(plan.trialDays),
          sortOrder: String(plan.sortOrder),
          isPopular: plan.isPopular,
          isPublic: plan.isPublic,
          isActive: plan.isActive,
          addonIds: plan.addonIds,
        }
      : { code: "", name: "", description: "", billingCycle: "monthly", priceMonthly: "", priceYearly: "", maxBranches: "", maxStaff: "", maxVehiclesPerMonth: "", trialDays: "30", sortOrder: String(nextSortOrder), isPopular: false, isPublic: true, isActive: true, addonIds: addons.filter((a) => a.isActive).map((a) => a.id) },
  });
  const { register, handleSubmit, setError, control, formState, getValues, setValue, resetField } = form;
  const errors = formState.errors;
  // Not saved: the yearly price is. The choice fills it in and follows it when edited by hand.
  const [discount, setDiscount] = useState(() => {
    const p = plan && matchingYearlyDiscount(paiseToInput(plan.priceMonthly), paiseToInput(plan.priceYearly));
    return p == null ? "" : String(p);
  });
  const fillYearly = (percent: string, monthly: string) => {
    if (percent === "") return;
    const yearly = discountedYearlyInput(monthly, Number(percent));
    if (yearly != null) setValue("priceYearly", yearly, { shouldDirty: true, shouldValidate: formState.isSubmitted });
  };
  const billingCycle = useWatch({ control, name: "billingCycle" });
  const infinite = billingCycle === "infinite";
  const yearlyPaise = inputToPaise(useWatch({ control, name: "priceYearly" }));
  /** A price that leaves the form goes back to its saved value, so a half-typed one can't block saving. */
  const pickCycle = (next: PlanInput["billingCycle"]) => {
    if (next === "monthly" || next === "infinite") resetField("priceYearly");
    if (next === "yearly" || next === "infinite") resetField("priceMonthly");
    if (next === "infinite") resetField("trialDays");
    const match = matchingYearlyDiscount(getValues("priceMonthly"), getValues("priceYearly"));
    setDiscount(match == null ? "" : String(match));
    setValue("billingCycle", next, { shouldDirty: true, shouldValidate: formState.isSubmitted });
  };
  /** The values waiting for a yes, and the garages that move to the new billing cycle with them. */
  const [moving, setMoving] = useState<{ values: PlanInput; garages: string[] } | null>(null);
  const keptMoving = useKept(moving);
  const close = () => {
    setClosing(true);
    router.replace(pathname, { scroll: false });
  };

  function submit(values: PlanInput, moveGarages = false) {
    startTransition(async () => {
      const r = await savePlanAction(plan?.id ?? null, { ...values, moveGarages });
      if (!r.ok && r.fieldErrors?.moveGarages) {
        setMoving({ values, garages: r.fieldErrors.moveGarages });
        return;
      }
      setMoving(null);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof PlanInput, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      close();
      router.refresh();
    });
  }

  const flag = (name: "isPopular" | "isPublic" | "isActive", label: string, help: string) => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-start gap-2 text-sm text-foreground">
          <Checkbox className="mt-0.5" checked={Boolean(field.value)} onCheckedChange={(v) => field.onChange(Boolean(v))} />
          <span>
            <span className="text-sm font-medium">{label}</span>
            <span className="block text-muted-foreground">{help}</span>
          </span>
        </label>
      )}
    />
  );

  return (
    <Dialog open={open && !closing} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{plan ? `Edit ${plan.name}` : "Create Plan"}</DialogTitle>
          <DialogDescription>Prices in rupees, including GST. Leave a price blank for contact-sales plans and a limit blank for unlimited.</DialogDescription>
        </DialogHeader>
        <form id="plan-form" method="post" onSubmit={handleSubmit((values) => submit(values))} className="flex max-h-[70vh] flex-col gap-5 overflow-y-auto px-0.5" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Plan Name" required error={errors.name?.message}>
              {(p) => <Input {...p} {...register("name")} placeholder="Professional" />}
            </FormField>
            <FormField label="Code" required error={errors.code?.message} help={plan?.everUsed ? "Locked: garages have used this plan." : "Stored on subscriptions; can't change once garages use it."}>
              {(p) => <Input {...p} {...register("code")} className="font-mono" placeholder="professional" readOnly={plan?.everUsed} />}
            </FormField>
          </div>
          <FormField label="Description" error={errors.description?.message}>
            {(p) => <Textarea {...p} {...register("description")} rows={2} maxLength={300} placeholder="For single-branch workshops with a parts store" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Billing Cycle" required error={errors.billingCycle?.message} help={infinite ? "Internal use: free, never expires, and garages can't see it." : undefined}>
              {(p) => (
                <SelectInput
                  {...p}
                  value={billingCycle}
                  options={plan && !plan.billingCycle ? OLDER_PLAN_OPTIONS : CYCLE_OPTIONS}
                  onChange={(v) => pickCycle(v as PlanInput["billingCycle"])}
                />
              )}
            </FormField>
            {!infinite && billingCycle !== "yearly" && (
              <FormField label="Monthly Price (₹)" error={errors.priceMonthly?.message}>
                {(p) => (
                  <Input
                    {...p}
                    {...register("priceMonthly", { onChange: (e) => !billingCycle && fillYearly(discount, e.target.value) })}
                    inputMode="decimal"
                    className="tabular-nums"
                    placeholder="2999"
                  />
                )}
              </FormField>
            )}
            {!billingCycle && (
              <FormField label="Yearly Discount" help="Fills in the yearly price.">
                {(p) => (
                  <SelectInput
                    {...p}
                    value={discount}
                    options={DISCOUNT_OPTIONS}
                    onChange={(v) => {
                      setDiscount(v);
                      fillYearly(v, getValues("priceMonthly"));
                    }}
                  />
                )}
              </FormField>
            )}
            {!infinite && billingCycle !== "monthly" && (
              <FormField
                label="Yearly Price (₹ per month)"
                error={errors.priceYearly?.message}
                help={yearlyPaise ? `${formatINR((yearlyPaise * 12) / 100)} billed yearly.` : "Monthly rate; garages pay 12 months at once."}
              >
                {(p) => (
                  <Input
                    {...p}
                    {...register("priceYearly", {
                      onChange: (e) => {
                        const match = matchingYearlyDiscount(getValues("priceMonthly"), e.target.value);
                        setDiscount(match == null ? "" : String(match));
                      },
                    })}
                    inputMode="decimal"
                    className="tabular-nums"
                    placeholder="2490"
                  />
                )}
              </FormField>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Branches" error={errors.maxBranches?.message}>
              {(p) => <Input {...p} {...register("maxBranches")} inputMode="numeric" className="tabular-nums" placeholder="Unlimited" />}
            </FormField>
            <FormField label="Staff Logins" error={errors.maxStaff?.message}>
              {(p) => <Input {...p} {...register("maxStaff")} inputMode="numeric" className="tabular-nums" placeholder="Unlimited" />}
            </FormField>
            <FormField label="Vehicles per Month" error={errors.maxVehiclesPerMonth?.message}>
              {(p) => <Input {...p} {...register("maxVehiclesPerMonth")} inputMode="numeric" className="tabular-nums" placeholder="Unlimited" />}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {!infinite && (
              <FormField label="Trial Days" required error={errors.trialDays?.message}>
                {(p) => <Input {...p} {...register("trialDays")} inputMode="numeric" className="tabular-nums" />}
              </FormField>
            )}
            <FormField label="Display Order" required error={errors.sortOrder?.message}>
              {(p) => <Input {...p} {...register("sortOrder")} inputMode="numeric" className="tabular-nums" />}
            </FormField>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {!infinite && flag("isPopular", "Popular", "Highlighted on the plan cards.")}
            {!infinite && flag("isPublic", "Public", "Garages can pick it themselves.")}
            {flag("isActive", "Active", "Inactive plans can't be chosen; current garages keep them.")}
          </div>
          <div role="group" aria-labelledby="plan-addons-label" className="flex flex-col gap-3 border-t border-border pt-4">
            <div>
              <p id="plan-addons-label" className="text-sm font-medium text-foreground">Add-ons</p>
              <p className="text-sm text-muted-foreground">Extras garages on this plan can buy. Garages keep add-ons they already have.</p>
            </div>
            {addons.length === 0 ? (
              <p className="text-sm text-muted-foreground">No add-ons yet. Create them under Add-ons.</p>
            ) : (
              <Controller
                control={control}
                name="addonIds"
                render={({ field }) => {
                  const ticked = new Set(field.value ?? []);
                  const toggle = (id: string, on: boolean) => field.onChange(on ? [...ticked, id] : [...ticked].filter((x) => x !== id));
                  return (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {addons.map((a) => (
                        <label key={a.id} className="flex items-start gap-2 text-sm text-foreground">
                          <Checkbox className="mt-0.5" checked={ticked.has(a.id)} onCheckedChange={(v) => toggle(a.id, Boolean(v))} />
                          <span>
                            <span className="text-sm font-medium">{a.name}</span>
                            <span className="block text-muted-foreground tabular-nums">
                              {formatINR(a.price / 100)} {(ADDON_UNIT_LABELS[a.unit] ?? a.unit).toLowerCase()}
                              {a.isActive ? "" : " · Inactive"}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  );
                }}
              />
            )}
          </div>
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="plan-form" disabled={pending}>
            {pending ? "Saving…" : plan ? "Save Plan" : "Create Plan"}
          </Button>
        </DialogFooter>
        <Dialog open={Boolean(moving)} onOpenChange={(o) => !o && setMoving(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {keptMoving && `Move ${keptMoving.garages.length} ${keptMoving.garages.length === 1 ? "garage" : "garages"} to ${CYCLE_LABELS[keptMoving.values.billingCycle || "monthly"]} billing?`}
              </DialogTitle>
              <DialogDescription>
                {keptMoving?.values.billingCycle === "infinite"
                  ? "They keep this plan free, with no expiry. Any trial, agreed price or renewal date no longer applies."
                  : plan?.billingCycle === "infinite"
                    ? "They stay on this plan. A paid period starts today at the new price."
                    : "They stay on this plan and keep their current end date. The new price replaces any agreed price."}
              </DialogDescription>
            </DialogHeader>
            <p className="flex gap-2 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span>
                {keptMoving?.garages.slice(0, 5).join(", ")}
                {keptMoving && keptMoving.garages.length > 5 ? ` and ${keptMoving.garages.length - 5} more` : ""}
              </span>
            </p>
            <DialogFooter>
              <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
              <Button disabled={pending} onClick={() => moving && submit(moving.values, true)}>
                {pending ? "Saving…" : "Move and Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
