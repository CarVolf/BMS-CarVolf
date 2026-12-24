import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { connection } from "next/server";
import { Check, Clock, Crown } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { ALWAYS_ON, CURRENT_RELEASE, MODULES } from "@bms-carvolf/config/modules";
import { PayPlanButton } from "@/features/payments-to-carvolf/pay-plan-button";
import { UpgradePlanButton } from "@/features/subscription/upgrade-plan";
import { getSubscriptionOverview, type SubscriptionOverview } from "@bms-carvolf/core/features/subscription/queries";
import { CYCLE_LABELS, daysUntil, neverEnds, NO_EXPIRY, periodPrice } from "@bms-carvolf/core/features/subscription/rules";
import { CycleLabel } from "@/features/subscription/cycle-label";
import { UsageMeters } from "@/features/subscription/usage-meters";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { subscriptionStatus, activeState } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Plan Details" };

const UNIT_LABELS: Record<string, string> = { month: "a month", booking: "a booking", user: "a user a month", branch: "a branch a month", credit_pack: "a credit pack", gb: "a GB a month" };

type PendingRequest = NonNullable<SubscriptionOverview["pendingRequest"]>;

/** Something to pay (or pay again after a rejection), and nothing already on its way. */
const canPayRequest = (r: PendingRequest) => Boolean(r.amountDue) && (!r.payment || r.payment.status === "rejected");

function requestNote(r: PendingRequest, canPay: boolean): string {
  const p = r.payment;
  if (p?.status === "rejected") return `CarVolf couldn't confirm your payment, reference ${p.reference}.`;
  if (p) {
    const paid = `Your payment of ${formatINR(p.amount / 100)} for ${p.planName} (${CYCLE_LABELS[p.cycle].toLowerCase()}) is ${p.status === "confirmed" ? "confirmed" : "being checked"}.`;
    return `${paid} CarVolf switches your plan after approving the request.`;
  }
  if (r.amountDue && canPay) return "The price includes GST. Pay now, and CarVolf switches your plan after confirming the payment. Choosing another plan replaces this request.";
  return "CarVolf will contact you to arrange payment. Choosing another plan replaces this request.";
}

export default async function SubscriptionPage() {
  const ctx = await requireModule("subscription");
  await connection(); // usage "this month" and trial days left depend on today
  const data = await getSubscriptionOverview();
  const { live, usage, plans, addons, pendingRequest } = data;
  const canSwitch = can(ctx.access, "subscription", "settings");
  const infinite = live?.cycle === "infinite";
  const daysLeftInPeriod = live && !infinite ? daysUntil(live.status === "trialing" && live.trialEndsAt ? live.trialEndsAt : live.currentPeriodEnd) : null;
  // What the garage has switched on (plan plus CarVolf's overrides), in menu order.
  const included = MODULES.filter((m) => m.release <= CURRENT_RELEASE && !ALWAYS_ON.includes(m.key) && !("feature" in m && m.feature) && ctx.access.modules.includes(m.key));
  const tag = live ? subscriptionStatus[live.status]! : null;
  // Older rows (the seed) have no stored price; fall back to the plan's list price.
  const periodAmount = live ? (live.price ?? periodPrice(live, live.cycle)) : null;
  const current = live ? { planId: live.planId, cycle: live.cycle, prices: { priceMonthly: live.priceMonthly, priceYearly: live.priceYearly } } : null;

  return (
    <>
      <PageHeader title="Plan Details" description={`${data.garageName}'s CarVolf plan, usage and add-ons.`} />
      <PageTabs section="settings" access={ctx.access} label="Settings" actions={canSwitch ? <UpgradePlanButton plans={plans} current={current} usage={usage} /> : undefined} />
      <div className="flex flex-col gap-4">
        {pendingRequest && (
          <div role="status" className="flex items-start gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
            <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="flex flex-1 flex-wrap items-center justify-between gap-3">
              <p>
                Request for {pendingRequest.planName} ({CYCLE_LABELS[pendingRequest.cycle].toLowerCase()}) sent {formatDate(pendingRequest.createdAt)}. {requestNote(pendingRequest, canSwitch)}
              </p>
              {canSwitch && canPayRequest(pendingRequest) && <PayPlanButton label={pendingRequest.payment ? "Check Payment" : `Pay ${formatINR(pendingRequest.amountDue! / 100)}`} />}
            </div>
          </div>
        )}

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Crown className="size-5" aria-hidden />
              </span>
              <div className="flex min-w-0 flex-col">
                <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Current Plan</span>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {live ? `${live.planName} Plan` : "No live plan"}
                  {tag && <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>}
                </CardTitle>
              </div>
            </div>
            {live && !infinite && periodAmount != null && (
              <CardAction className="text-right">
                <span className="block text-xl font-semibold tabular-nums">{formatINR(periodAmount / 100)}</span>
                <span className="text-xs text-muted-foreground">per {live.cycle === "yearly" ? "year" : "month"}</span>
              </CardAction>
            )}
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {live ? (
              <>
                <DetailList
                  columns={3}
                  items={[
                    ["Billing", <CycleLabel key="b" cycle={live.cycle} />],
                    [live.status === "trialing" ? "Trial Ends" : "Valid Till", neverEnds(live.currentPeriodEnd) ? NO_EXPIRY : formatDate(live.currentPeriodEnd)],
                    ["Days Left", daysLeftInPeriod != null ? (daysLeftInPeriod > 0 ? `${daysLeftInPeriod} days` : "Ended") : null],
                    ["Branches", live.maxBranches == null ? "Unlimited" : formatNumber(live.maxBranches)],
                    ["Staff", live.maxStaff == null ? "Unlimited" : formatNumber(live.maxStaff)],
                    ["Vehicles a Month", live.maxVehiclesPerMonth == null ? "Unlimited" : formatNumber(live.maxVehiclesPerMonth)],
                  ]}
                />
                <div className="border-t border-border pt-5">
                  <h3 className="mb-3 text-sm font-medium">Included in Your Plan</h3>
                  <ul className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    {included.map((m) => (
                      <li key={m.key} className="flex items-center gap-2">
                        <Check className="size-4 shrink-0 text-success-text" aria-hidden />
                        {m.label}
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No live plan. Only Overview, Garage Profile, Settings and Plan Details are open. Use Choose a Plan to pick one.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Usage</CardTitle>
            <CardDescription>Months run on India time.</CardDescription>
          </CardHeader>
          <CardContent>
            <UsageMeters usage={usage} limits={live} />
          </CardContent>
        </Card>

        {!canSwitch && <p className="text-sm text-muted-foreground">Only someone with Plan Details settings rights (usually the Garage Admin) can change the plan.</p>}

        <Card className="gap-0 pb-0">
          <CardHeader className="pb-3">
            <CardTitle>Add-ons</CardTitle>
            <CardDescription>Ask CarVolf to add any of these to your garage.</CardDescription>
          </CardHeader>
          {addons.length === 0 ? (
            <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">No add-ons available yet.</p>
          ) : (
            <ul>
              {addons.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
                  <span className="text-sm text-foreground">{a.name}</span>
                  <span className="flex items-center gap-3">
                    {a.active > 0 && <StatusBadge tone={activeState.active.color}>{a.active > 1 ? `${activeState.active.label} · ${a.active}` : activeState.active.label}</StatusBadge>}
                    <span className="text-sm tabular-nums text-muted-foreground">
                      {formatINR(a.price / 100)} {UNIT_LABELS[a.unit] ?? `per ${a.unit}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
