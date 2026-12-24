"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { FormReasonSelect } from "@/components/forms/reason-select";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { FormSelect, SelectInput } from "@/components/forms/fields";
import { formatINR } from "@bms-carvolf/utils/format";
import { CYCLE_LABELS, BILLING_CYCLES, cycleFor, monthlyEquivalent, periodPrice, planCycles, type BillingCycle } from "@bms-carvolf/core/features/subscription/rules";
import {
  approveGarage,
  archiveGarageAction,
  cancelGarageSubscription,
  changeGaragePlan,
  eraseGarageAction,
  extendGarageTrial,
  restoreGarageAction,
  setGarageStatus,
  type InviteLink,
} from "@bms-carvolf/core/features/platform/garages/actions";
import {
  archiveGarageSchema,
  cancelSubscriptionSchema,
  eraseGarageSchema,
  restoreGarageSchema,
  type ArchiveGarageInput,
  changePlanSchema,
  extendTrialSchema,
  garageStatusSchema,
  TRIAL_EXTENSIONS,
  type CancelSubscriptionInput,
  type ChangePlanInput,
  type ExtendTrialInput,
  type GarageStatusInput,
} from "@bms-carvolf/core/features/platform/garages/schemas";
import type { ConsolePlan } from "@bms-carvolf/core/features/platform/garages/queries";
import { useKept } from "@bms-carvolf/ui/presence-for";

type Target = { id: string; name: string };
type DialogProps = { garage: Target; open: boolean; onOpenChange: (open: boolean) => void };

const rupees = (paise: number | null) => (paise == null ? "Custom price" : formatINR(paise / 100));

/** Price line for a plan and cycle: "₹2,490.00 a month, billed yearly (₹29,880.00)". */
export function planPriceText(plan: Pick<ConsolePlan, "priceMonthly" | "priceYearly">, cycle: BillingCycle): string {
  if (cycle === "infinite") return "Internal plan, free with no expiry";
  const month = monthlyEquivalent(plan, cycle);
  if (month == null) return "Custom price (contact sales)";
  if (month === 0) return "Free";
  return cycle === "monthly" ? `${rupees(month)} a month` : `${rupees(month)} a month, billed yearly (${rupees(periodPrice(plan, cycle))})`;
}

function useAction() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(work: () => Promise<{ ok: boolean; message?: string; fieldErrors?: Record<string, string[]> }>, onDone: () => void, onFieldErrors?: (e: Record<string, string[]>) => void) {
    setError(null);
    startTransition(async () => {
      const r = await work();
      if (!r.ok) {
        // Errors that belong to a field show under that field only, not twice.
        if (r.fieldErrors && Object.keys(r.fieldErrors).length && onFieldErrors) onFieldErrors(r.fieldErrors);
        else setError(r.message ?? "Couldn't save. Try again.");
        return;
      }
      if (r.message) toast.success(r.message);
      onDone();
      router.refresh();
    });
  }
  return { pending, error, setError, run };
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

export function ApproveDialog({ garage, open, onOpenChange }: DialogProps) {
  const { pending, error, run } = useAction();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Approve {garage.name}?</DialogTitle>
          <DialogDescription>The garage team can sign in and start work. The plan&apos;s trial or billing period carries on as set.</DialogDescription>
        </DialogHeader>
        <FormError message={error} />
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button disabled={pending} onClick={() => run(() => approveGarage(garage.id), () => onOpenChange(false))}>
            Approve Garage
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_COPY = {
  active: { title: "Activate", button: "Activate Garage", description: "The garage team can sign in and work again.", reasons: REASONS.garageActive },
  inactive: { title: "Deactivate", button: "Deactivate Garage", description: "Nobody at the garage can open it until it's activated again. Data is kept.", reasons: REASONS.garageInactive },
  suspended: { title: "Suspend", button: "Suspend Garage", description: "Blocks the garage, for example over unpaid dues or misuse. Data is kept.", reasons: REASONS.garageSuspended },
} as const;

export function StatusDialog({ garage, status, open, onOpenChange }: DialogProps & { status: "active" | "inactive" | "suspended" }) {
  const { pending, error, run } = useAction();
  const form = useForm<GarageStatusInput>({ resolver: zodResolver(garageStatusSchema, undefined, { raw: true }) as never, defaultValues: { status, reason: "" } });
  const copy = STATUS_COPY[status];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset({ status, reason: "" });
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {copy.title} {garage.name}?
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <form
          id="garage-status-form"
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={form.handleSubmit((v) =>
            run(
              () => setGarageStatus(garage.id, { ...v, status }),
              () => onOpenChange(false),
              (e) => e.reason && form.setError("reason", { message: e.reason[0] }),
            ),
          )}
        >
          <FormField label="Reason" required={status !== "active"} error={form.formState.errors.reason?.message} help="Saved in the garage's activity log.">
            {(p) => <FormReasonSelect {...p} control={form.control} name="reason" reasons={STATUS_COPY[status].reasons} maxLength={500} />}
          </FormField>
          <FormError message={error} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="garage-status-form" variant={status === "active" ? "default" : "destructive"} disabled={pending}>
            {copy.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ChangePlanDialog({
  garage,
  plans,
  current,
  open,
  onOpenChange,
}: DialogProps & { plans: ConsolePlan[]; current: { planId: string | null; cycle: BillingCycle | null } }) {
  const { pending, error, run } = useAction();
  const defaults: ChangePlanInput = { planId: current.planId ?? "", cycle: current.cycle ?? "monthly", note: "" };
  const form = useForm<ChangePlanInput>({ resolver: zodResolver(changePlanSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const planId = useWatch({ control: form.control, name: "planId" });
  const cycle = useWatch({ control: form.control, name: "cycle" }) as BillingCycle;
  const selected = plans.find((p) => p.id === planId);
  const errors = form.formState.errors;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset(defaults);
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Change Plan · {garage.name}</DialogTitle>
          <DialogDescription>The current plan closes now and the new one starts today. A running trial keeps its end date.</DialogDescription>
        </DialogHeader>
        <form
          id="change-plan-form"
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={form.handleSubmit((v) =>
            run(
              () => changeGaragePlan(garage.id, v),
              () => onOpenChange(false),
              (e) => Object.entries(e).forEach(([k, m]) => form.setError(k as keyof ChangePlanInput, { message: m[0] })),
            ),
          )}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Plan" required error={errors.planId?.message}>
              {(p) => (
                <Controller
                  control={form.control}
                  name="planId"
                  render={({ field }) => (
                    <SelectInput
                      {...p}
                      value={field.value}
                      onBlur={field.onBlur}
                      onChange={(id) => {
                        field.onChange(id);
                        const next = plans.find((pl) => pl.id === id);
                        if (next) form.setValue("cycle", cycleFor(next, form.getValues("cycle") as BillingCycle), { shouldDirty: true });
                      }}
                      options={plans.map((pl) => ({ value: pl.id, label: pl.isPublic ? pl.name : `${pl.name} (private)` }))}
                      placeholder="Choose a plan"
                    />
                  )}
                />
              )}
            </FormField>
            <FormField label="Billing Cycle" required error={errors.cycle?.message}>
              {(p) => <FormSelect {...p} control={form.control} name="cycle" options={(selected ? planCycles(selected) : BILLING_CYCLES).map((c) => ({ value: c, label: CYCLE_LABELS[c] }))} />}
            </FormField>
          </div>
          {selected && <p className="text-sm text-muted-foreground">{planPriceText(selected, cycle)}</p>}
          <FormField label="Note" error={errors.note?.message} help="Optional. Saved in the activity log.">
            {(p) => <Textarea {...p} {...form.register("note")} rows={2} />}
          </FormField>
          <FormError message={error} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="change-plan-form" disabled={pending}>
            Change Plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ExtendTrialDialog({ garage, open, onOpenChange }: DialogProps) {
  const { pending, error, run } = useAction();
  const form = useForm<ExtendTrialInput>({ resolver: zodResolver(extendTrialSchema, undefined, { raw: true }) as never, defaultValues: { days: "14" } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Extend Trial · {garage.name}</DialogTitle>
          <DialogDescription>Days are added to the current trial end date.</DialogDescription>
        </DialogHeader>
        <form id="extend-trial-form" method="post" noValidate onSubmit={form.handleSubmit((v) => run(() => extendGarageTrial(garage.id, v), () => onOpenChange(false)))} className="flex flex-col gap-4">
          <FormField label="Extend By" required error={form.formState.errors.days?.message}>
            {(p) => <FormSelect {...p} control={form.control} name="days" options={TRIAL_EXTENSIONS.map((d) => ({ value: d, label: `${d} days` }))} />}
          </FormField>
          <FormError message={error} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="extend-trial-form" disabled={pending}>
            Extend Trial
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CancelSubscriptionDialog({ garage, planName, open, onOpenChange }: DialogProps & { planName: string }) {
  const { pending, error, run } = useAction();
  const form = useForm<CancelSubscriptionInput>({ resolver: zodResolver(cancelSubscriptionSchema, undefined, { raw: true }) as never, defaultValues: { reason: "" } });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset({ reason: "" });
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cancel {planName} for {garage.name}?</DialogTitle>
          <DialogDescription>Ends the plan today. The garage keeps only Overview, Profile, Settings and Plan Details until a plan is started again.</DialogDescription>
        </DialogHeader>
        <form
          id="cancel-subscription-form"
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={form.handleSubmit((v) => run(() => cancelGarageSubscription(garage.id, v), () => onOpenChange(false)))}
        >
          <FormField label="Reason" required error={form.formState.errors.reason?.message}>
            {(p) => <FormReasonSelect {...p} control={form.control} name="reason" reasons={REASONS.cancelSubscription} maxLength={500} />}
          </FormField>
          <FormError message={error} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Keep Plan</Button></DialogClose>
          <Button type="submit" form="cancel-subscription-form" variant="destructive" disabled={pending}>
            Cancel Subscription
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The people and their one-time links (or why there's no link, e.g. they already have a password). */
export function InviteLinkList({ invites }: { invites: InviteLink[] }) {
  return (
    <ul className="flex flex-col gap-4">
      {invites.map((i) => (
        <li key={i.email} className="flex flex-col gap-2">
          <div>
            <p className="text-sm font-medium text-foreground">
              {i.name} · {i.roleName}
            </p>
            <p className="text-xs text-muted-foreground">{i.email}</p>
          </div>
          {i.url ? <CopyLink url={i.url} label={`Set-password link for ${i.name}`} /> : <p className="text-sm text-muted-foreground">{i.message}</p>}
        </li>
      ))}
    </ul>
  );
}

function CopyLink({ url, label }: { url: string; label: string }) {
  return (
    <div className="flex gap-2">
      <Input aria-label={label} readOnly value={url} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
      <Button
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            toast.success("Link copied.");
          } catch {
            toast.error("Couldn't copy. Select the link and copy it manually.");
          }
        }}
      >
        <Copy />
        Copy
      </Button>
    </div>
  );
}

/**
 * One-time set-password links, shown once. The parent drops the links from state on close,
 * so they're gone from memory and can't be reopened.
 */
export function InviteLinksDialog({ title, description, invites, onClose }: { title: string; description?: string; invites: InviteLink[] | null; onClose: () => void }) {
  // Keep showing the last value while the dialog fades out after it is cleared.
  const keptInvites = useKept(invites);
  return (
    <Dialog open={invites !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? "Each person is emailed their own link. You can also send it yourself. Links work once and expire in 72 hours."}</DialogDescription>
        </DialogHeader>
        <InviteLinkList invites={keptInvites ?? []} />
        <p className="text-xs text-muted-foreground">These links aren&apos;t shown again. Issue a new one from the garage&apos;s Team tab if one is lost.</p>
        <DialogFooter>
          <DialogClose asChild><Button>Done</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const LIFECYCLE_COPY = {
  archive: {
    title: "Archive",
    button: "Archive Garage",
    description: "The garage leaves the Garages list and nobody at it can sign in. Its jobs, invoices, customers, plan and team are kept, and you can restore it from Garages → Archived.",
  },
  restore: {
    title: "Restore",
    button: "Restore Garage",
    description: "The garage comes back with its data, plan and team as they were. Its status is unchanged, so a suspended garage stays suspended.",
  },
  erase: {
    title: "Erase",
    button: "Erase Permanently",
    description:
      "Deletes the garage and all its jobs, invoices, payments, customers, vehicles, parts and stock, and the logins of people who work only there. This can't be undone; only a database backup can bring it back.",
  },
} as const;

export type LifecycleMode = keyof typeof LIFECYCLE_COPY;

/**
 * Archive, Restore and Erase. Super Admin only (the server checks too). The garage code,
 * typed, is the confirmation, so a click alone can't archive or erase the wrong garage.
 */
export function GarageLifecycleDialog({
  garage,
  mode,
  open,
  onOpenChange,
  onDone,
}: DialogProps & { garage: Target & { code: string }; mode: LifecycleMode; onDone?: () => void }) {
  const { pending, error, run } = useAction();
  const schema = mode === "archive" ? archiveGarageSchema : mode === "restore" ? restoreGarageSchema : eraseGarageSchema;
  const defaults = { confirmCode: "", reason: "" };
  const form = useForm<ArchiveGarageInput>({ resolver: zodResolver(schema, undefined, { raw: true }) as never, defaultValues: defaults });
  const errors = form.formState.errors;
  const copy = LIFECYCLE_COPY[mode];
  const action = (v: ArchiveGarageInput) =>
    mode === "archive" ? archiveGarageAction(garage.id, v) : mode === "restore" ? restoreGarageAction(garage.id, { confirmCode: v.confirmCode }) : eraseGarageAction(garage.id, { confirmCode: v.confirmCode });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset(defaults);
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {copy.title} {garage.name}?
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <form
          id="garage-lifecycle-form"
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={form.handleSubmit((v) =>
            run(
              () => action(v),
              () => {
                onOpenChange(false);
                onDone?.();
              },
              (e) => Object.entries(e).forEach(([k, m]) => form.setError(k as keyof ArchiveGarageInput, { message: m[0] })),
            ),
          )}
        >
          {mode === "archive" && (
            <FormField label="Reason" required error={errors.reason?.message} help="Saved in the garage's history.">
              {(p) => <FormReasonSelect {...p} control={form.control} name="reason" reasons={REASONS.archiveGarage} maxLength={500} />}
            </FormField>
          )}
          <FormField
            label="Garage Code"
            required
            error={errors.confirmCode?.message}
            help={`Type ${garage.code} to confirm.`}
          >
            {(p) => <Input {...p} {...form.register("confirmCode")} className="font-mono uppercase" autoComplete="off" spellCheck={false} />}
          </FormField>
          <FormError message={error} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="garage-lifecycle-form" variant={mode === "restore" ? "default" : "destructive"} disabled={pending}>
            {copy.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
