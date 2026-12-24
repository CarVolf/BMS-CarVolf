"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { formatINR } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import { switchPlan } from "@bms-carvolf/core/features/subscription/actions";
import type { PlanCard } from "@bms-carvolf/core/features/subscription/queries";
import {
  bestYearlySaving,
  classifySwitch,
  CYCLE_LABELS,
  limitBreaches,
  monthlyEquivalent,
  offersCycle,
  PAID_CYCLES,
  periodPrice,
  planLimitsText,
  yearlySavingPercent,
  type CurrentPlan,
  type PaidCycle,
  type Usage,
} from "@bms-carvolf/core/features/subscription/rules";
import { planBadge } from "@bms-carvolf/core/config/status";
import { segmentedItem, segmentedItemActive, segmentedTrack } from "@bms-carvolf/ui/segmented";
import { useKept } from "@bms-carvolf/ui/presence-for";

const rupees = (paise: number) => formatINR(paise / 100);
const MODULES_SHOWN = 8;

export function PlanPicker({
  plans,
  current,
  usage,
  canSwitch,
}: {
  plans: PlanCard[];
  current: CurrentPlan;
  usage: Usage;
  canSwitch: boolean;
}) {
  const router = useRouter();
  // Each plan is sold monthly, yearly or (older plans) both; a cycle no plan is sold on isn't offered.
  const cycles = PAID_CYCLES.filter((c) => plans.some((p) => offersCycle(p, c)));
  const [cycle, setCycle] = useState<PaidCycle>(() => cycles.find((c) => c === current?.cycle) ?? cycles[0] ?? "monthly");
  const [confirm, setConfirm] = useState<{ plan: PlanCard; kind: "immediate" | "request" } | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const saving = bestYearlySaving(plans);

  function submit() {
    if (!confirm) return;
    setError(null);
    startTransition(async () => {
      const r = await switchPlan({ planId: confirm.plan.id, cycle });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast.success(r.message);
      setConfirm(null);
      router.refresh();
    });
  }

  // Keep showing the last value while the dialog fades out after it is cleared.
  const keptConfirm = useKept(confirm);
  return (
    <section className="flex flex-col gap-4" aria-labelledby="plans-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="plans-heading" className="text-lg font-semibold text-foreground">
          Plans
        </h2>
        {cycles.length > 1 && (
          <div role="radiogroup" aria-label="Billing cycle" className={segmentedTrack}>
            {cycles.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={cycle === c}
                onClick={() => setCycle(c)}
                className={cn(segmentedItem, cycle === c && segmentedItemActive)}
              >
                {CYCLE_LABELS[c]}
                {c === "yearly" && saving ? <span className="text-xs text-success-text">Save up to {saving}%</span> : null}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {plans.filter((p) => offersCycle(p, cycle)).map((p) => {
          const month = monthlyEquivalent(p, cycle);
          const kind = classifySwitch(current, { planId: p.id, prices: p }, cycle);
          const breaches = kind === "immediate" ? limitBreaches(usage, p) : [];
          const isCurrent = kind === "same";
          const planSaving = cycle === "yearly" ? yearlySavingPercent(p) : null;
          return (
            <Card key={p.id} className={cn(isCurrent && "border-ring")}>
              <CardHeader>
                <CardTitle className="flex items-center justify-between gap-2">
                  {p.name}
                  {isCurrent ? <StatusBadge tone={planBadge.current.color}>{planBadge.current.label}</StatusBadge> : p.isPopular ? <StatusBadge tone={planBadge.popular.color}>{planBadge.popular.label}</StatusBadge> : null}
                </CardTitle>
                <div>
                  {month == null ? (
                    <p className="text-lg font-semibold text-foreground">Custom</p>
                  ) : (
                    <p className="text-lg font-semibold tabular-nums text-foreground">
                      {month === 0 ? "Free" : rupees(month)}
                      {month > 0 && <span className="text-sm text-muted-foreground"> / month</span>}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {month == null
                      ? "Priced for your garage"
                      : cycle === "yearly" && month > 0
                        ? `${rupees(periodPrice(p, cycle)!)} billed yearly${planSaving ? ` · saves ${planSaving}%` : ""}`
                        : month > 0
                          ? "Billed monthly"
                          : "No payment needed"}
                  </p>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  {planLimitsText(p)}
                </p>
                <ul className="flex flex-col gap-1.5">
                  {p.modules.slice(0, MODULES_SHOWN).map((m) => (
                    <li key={m} className="flex items-center gap-2 text-sm text-foreground">
                      <Check className="size-3.5 text-primary" aria-hidden />
                      {m}
                    </li>
                  ))}
                  {p.modules.length > MODULES_SHOWN && <li className="text-sm text-muted-foreground">and {p.modules.length - MODULES_SHOWN} more</li>}
                </ul>
                {breaches.length > 0 && <p className="text-xs text-destructive">Over this plan&apos;s limits: {breaches.join(", ")}.</p>}
              </CardContent>
              {canSwitch && (
                <CardFooter>
                  <Button
                    className="w-full"
                    variant={isCurrent ? "outline" : kind === "request" ? "default" : "outline"}
                    disabled={isCurrent || breaches.length > 0}
                    onClick={() => !isCurrent && setConfirm({ plan: p, kind: kind as "immediate" | "request" })}
                  >
                    {isCurrent ? "Current Plan" : kind === "request" ? `Request ${p.name}` : `Switch to ${p.name}`}
                  </Button>
                </CardFooter>
              )}
            </Card>
          );
        })}
      </div>

      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => {
          if (!o) {
            setConfirm(null);
            setError(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {keptConfirm?.kind === "request" ? "Request" : "Switch to"} {keptConfirm?.plan.name} ({CYCLE_LABELS[cycle].toLowerCase()})?
            </DialogTitle>
            <DialogDescription>
              {keptConfirm?.kind === "request"
                ? "CarVolf gets your request and contacts you to arrange payment. Your current plan stays until then."
                : "Takes effect now. Modules not in the new plan are hidden for everyone at the garage; your records are kept."}
            </DialogDescription>
          </DialogHeader>
          <form
            id="switch-plan-form"
            method="post"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button type="submit" form="switch-plan-form" disabled={pending}>
              {keptConfirm?.kind === "request" ? "Send Request" : "Switch Plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
