import { addDays, addMonths, addYears } from "date-fns";
import { formatNumber } from "@bms-carvolf/utils/format";

/**
 * Pure subscription rules shared by the console, the garage-side /subscription screen,
 * the subscription service and unit tests. No database access.
 *
 * Prices are paise. `priceYearly` is the per-month price when billed yearly (the seed stores
 * ₹2,490 against ₹2,999 monthly), so a yearly period costs priceYearly × 12.
 */

/** Cycles a garage pays by. */
export const PAID_CYCLES = ["monthly", "yearly"] as const;
export type PaidCycle = (typeof PAID_CYCLES)[number];
/** `infinite` is for CarVolf's own use: free, never expires or renews, and garages can't pick it. */
export const BILLING_CYCLES = [...PAID_CYCLES, "infinite"] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];
export const CYCLE_LABELS: Record<BillingCycle, string> = { monthly: "Monthly", yearly: "Yearly", infinite: "Infinite" };
/** Shown on screen instead of the label. */
export const CYCLE_SYMBOLS: Partial<Record<BillingCycle, string>> = { infinite: "∞" };
/** A choice in a billing cycle list. */
export const cycleOption = (c: BillingCycle) => ({ value: c as string, label: CYCLE_LABELS[c], symbol: CYCLE_SYMBOLS[c] });

/** Period end stored for an infinite subscription (the column is required). Show it with `neverEnds`. */
export const INFINITE_END = new Date("9999-12-31T00:00:00Z");
export const neverEnds = (end: Date) => end.getTime() >= INFINITE_END.getTime();
export const NO_EXPIRY = "No expiry";

export const LIVE_SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due"] as const;
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "cancelled" | "expired";

export type PlanPrices = { priceMonthly: number | null; priceYearly: number | null };
/** The one cycle a plan is sold on; null = monthly and yearly. */
export type PlanBilling = { billingCycle: BillingCycle | null };
export type PlanLimits = { maxBranches: number | null; maxStaff: number | null; maxVehiclesPerMonth: number | null };
export type Usage = {
  branches: number;
  staff: number;
  vehicles: number;
  customers: number;
  /** Check-ins this calendar month (IST): what "vehicles per month" limits count. */
  vehiclesThisMonth: number;
  jobSheetsThisMonth: number;
};

/** The cycles a garage can choose on this plan. */
export function planCycles(plan: PlanBilling): readonly BillingCycle[] {
  return plan.billingCycle ? [plan.billingCycle] : PAID_CYCLES;
}

export function offersCycle(plan: PlanBilling, cycle: BillingCycle): boolean {
  return planCycles(plan).includes(cycle);
}

/** `cycle` if the plan is sold on it, else the plan's own cycle. */
export function cycleFor(plan: PlanBilling, cycle: BillingCycle): BillingCycle {
  return offersCycle(plan, cycle) ? cycle : planCycles(plan)[0]!;
}

export function cycleRefusal(planName: string, plan: PlanBilling): string {
  if (plan.billingCycle === "infinite") return `${planName} is an infinite plan. Choose the Infinite billing cycle or another plan.`;
  return `${planName} is billed ${planCycles(plan).map((c) => CYCLE_LABELS[c].toLowerCase()).join(" or ")} only. Choose that billing cycle or another plan.`;
}

/** Per-month price for a cycle; null = contact sales. */
export function monthlyEquivalent(plan: PlanPrices, cycle: BillingCycle): number | null {
  if (cycle === "infinite") return 0;
  return cycle === "monthly" ? plan.priceMonthly : plan.priceYearly;
}

/** Price of one billing period; null = contact sales. */
export function periodPrice(plan: PlanPrices, cycle: BillingCycle): number | null {
  if (cycle === "infinite") return 0;
  if (cycle === "monthly") return plan.priceMonthly;
  return plan.priceYearly == null ? null : plan.priceYearly * 12;
}

/** Whole-percent saving of yearly over monthly billing, or null when there is none. */
export function yearlySavingPercent(plan: PlanPrices): number | null {
  const m = plan.priceMonthly;
  const y = plan.priceYearly;
  if (m == null || y == null || m <= 0 || y >= m) return null;
  return Math.round(((m - y) / m) * 100);
}

/** The best yearly saving across plans (for the cycle toggle), or null. */
export function bestYearlySaving(plans: readonly PlanPrices[]): number | null {
  const all = plans.map(yearlySavingPercent).filter((n): n is number => n != null);
  return all.length ? Math.max(...all) : null;
}

export function periodEnd(start: Date, cycle: BillingCycle): Date {
  if (cycle === "infinite") return INFINITE_END;
  return cycle === "monthly" ? addMonths(start, 1) : addYears(start, 1);
}

export function trialEnd(start: Date, days: number): Date {
  return addDays(start, days);
}

/** Usage over a plan's limits, one sentence each. Empty = within limits. */
export function limitBreaches(usage: Usage, limits: PlanLimits): string[] {
  const out: string[] = [];
  if (limits.maxBranches != null && usage.branches > limits.maxBranches) {
    out.push(`${usage.branches} active branches (limit ${limits.maxBranches})`);
  }
  if (limits.maxStaff != null && usage.staff > limits.maxStaff) {
    out.push(`${usage.staff} active staff (limit ${limits.maxStaff})`);
  }
  if (limits.maxVehiclesPerMonth != null && usage.vehiclesThisMonth > limits.maxVehiclesPerMonth) {
    out.push(`${usage.vehiclesThisMonth} vehicles checked in this month (limit ${limits.maxVehiclesPerMonth})`);
  }
  return out;
}

export function downgradeRefusal(planName: string, breaches: readonly string[]): string {
  return `Can't move to ${planName}: the garage has ${breaches.join(", ")}. Reduce usage first or choose a larger plan.`;
}

export type CurrentPlan = { planId: string; cycle: BillingCycle; prices: PlanPrices } | null;
export type SwitchKind = "same" | "immediate" | "request";

/**
 * How a garage-side plan switch is handled. Immediate only when nothing needs paying:
 * the target costs the same or less per month and the commitment doesn't grow (monthly → yearly
 * is an upfront payment). Everything else is a request for CarVolf (payment gateway is R2).
 * Limits are checked separately; an immediate downgrade over limits is refused, not requested.
 */
export function classifySwitch(current: CurrentPlan, target: { planId: string; prices: PlanPrices }, cycle: BillingCycle): SwitchKind {
  if (current && current.planId === target.planId && current.cycle === cycle) return "same";
  if (current?.cycle === "infinite") return "request"; // CarVolf set this plan up; leaving it is CarVolf's call
  const next = monthlyEquivalent(target.prices, cycle);
  if (next == null) return "request"; // contact sales
  if (next === 0) return "immediate"; // free plans never need payment
  if (!current) return "request";
  const now = monthlyEquivalent(current.prices, current.cycle);
  if (now == null) return "request";
  if (cycle === "yearly" && current.cycle === "monthly") return "request";
  return next <= now ? "immediate" : "request";
}

/** Garage status that matches a live subscription, for garages that are usable (trial/active). */
export function garageStatusFor(subscription: { status: string } | null | undefined): "trial" | "active" {
  return subscription?.status === "trialing" ? "trial" : "active";
}

/** Whole days from now until a date (negative once it has passed). */
export function daysUntil(date: Date, now: Date = new Date()): number {
  return Math.ceil((date.getTime() - now.getTime()) / 864e5);
}

/** "1 branch · 15 staff · 2,500 vehicles a month" for plan cards. */
export function planLimitsText(p: PlanLimits): string {
  return [
    p.maxBranches == null ? "Unlimited branches" : `${formatNumber(p.maxBranches)} ${p.maxBranches === 1 ? "branch" : "branches"}`,
    p.maxStaff == null ? "unlimited staff" : `${formatNumber(p.maxStaff)} staff`,
    p.maxVehiclesPerMonth == null ? "unlimited vehicles" : `${formatNumber(p.maxVehiclesPerMonth)} vehicles a month`,
  ].join(" · ");
}
