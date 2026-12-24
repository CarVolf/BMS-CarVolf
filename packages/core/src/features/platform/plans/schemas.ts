import { z } from "zod";
import { ALWAYS_ON, isModuleKey, type ModuleKey } from "@bms-carvolf/config/modules";
import { rupeesToPaise } from "../../../lib/money";
import { optionalText, requiredText } from "../../../lib/validation";
import { subscriptionStatus } from "../../../config/status";
import { BILLING_CYCLES, offersCycle, type BillingCycle } from "../../subscription/rules";

/*
 * Plans console: catalogue, plan access (plan_module), subscriptions and add-ons.
 * Money is stored in paise and entered in rupees. `priceYearly` is the per-month price when
 * billed yearly (₹2,490 against ₹2,999 monthly), matching src/features/subscription/rules.ts.
 * A plan is sold on one cycle (`billingCycle`); null means monthly and yearly, which
 * only older plans have. An `infinite` plan is internal: no price, trial or expiry, never public.
 */

const code = (label: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,31}$/, `Use 2–32 lowercase letters, digits or _ for the ${label} code, starting with a letter.`);

/** "" = null (contact sales / unlimited); otherwise rupees with up to 2 decimals. */
const optionalRupees = (label: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const clean = v.replace(/[₹,\s]/g, "");
      if (!clean) return null;
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) {
        ctx.addIssue({ code: "custom", message: `Enter the ${label} in rupees, e.g. 2999 or 2999.50.` });
        return z.NEVER;
      }
      return rupeesToPaise(clean);
    });

const rupees = (label: string) =>
  optionalRupees(label).refine((v): v is number => v !== null, `Enter the ${label} in rupees.`);

const optionalCount = (label: string, max = 1_000_000) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (!v) return null;
      if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > max) {
        ctx.addIssue({ code: "custom", message: `Enter a whole number of ${label} from 1, or leave blank for unlimited.` });
        return z.NEVER;
      }
      return Number(v);
    });

const wholeNumber = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, `Enter ${label} from ${min} to ${max}.`)
    .transform(Number);

export const planSchema = z.object({
  code: code("plan"),
  name: requiredText("the plan name", 60),
  description: optionalText(300).transform((v) => v ?? null),
  /** "" = both cycles: kept for older plans, refused for new ones (service). */
  billingCycle: z.enum([...BILLING_CYCLES, ""], "Choose a billing cycle.").transform((v) => v || null),
  priceMonthly: optionalRupees("monthly price"),
  priceYearly: optionalRupees("yearly price per month"),
  maxBranches: optionalCount("branches", 1000),
  maxStaff: optionalCount("staff", 100_000),
  maxVehiclesPerMonth: optionalCount("vehicles", 10_000_000),
  trialDays: wholeNumber("trial days", 0, 90),
  sortOrder: wholeNumber("a display order", 0, 99),
  isPopular: z.boolean(),
  isPublic: z.boolean(),
  isActive: z.boolean(),
});
export type PlanValues = z.output<typeof planSchema>;

/**
 * Drops the price of a cycle the plan isn't sold on, so nothing can charge or list it, and keeps
 * infinite plans internal: no trial, and never shown to garages.
 */
export function normalisePlanCycle(v: PlanValues): PlanValues {
  return {
    ...v,
    priceMonthly: offersCycle(v, "monthly") ? v.priceMonthly : null,
    priceYearly: offersCycle(v, "yearly") ? v.priceYearly : null,
    ...(v.billingCycle === "infinite" ? { trialDays: 0, isPublic: false, isPopular: false } : {}),
  };
}
/**
 * The plan form: the plan's own fields plus the add-ons its garages can buy (saved to plan_addon).
 * Left out, an edit keeps the plan's add-ons and a new plan gets every active one.
 */
export const planFormSchema = planSchema.extend({
  addonIds: z.array(z.uuid()).max(200).optional(),
  /** Set after the admin has seen which garages move to the plan's new billing cycle. */
  moveGarages: z.boolean().optional(),
});
export type PlanInput = z.input<typeof planFormSchema>;

export const ADDON_UNITS = [
  { value: "month", label: "Per Month" },
  { value: "user", label: "Per User" },
  { value: "branch", label: "Per Branch" },
  { value: "booking", label: "Per Booking" },
  { value: "credit_pack", label: "Per Credit Pack" },
  { value: "gb", label: "Per GB" },
] as const;
export const ADDON_UNIT_LABELS: Record<string, string> = Object.fromEntries(ADDON_UNITS.map((u) => [u.value, u.label]));

export const addonSchema = z.object({
  code: code("add-on"),
  name: requiredText("the add-on name", 80),
  unit: z.enum(ADDON_UNITS.map((u) => u.value) as [string, ...string[]], "Choose a unit."),
  price: rupees("price"),
  isActive: z.boolean(),
});
export type AddonInput = z.input<typeof addonSchema>;

export const planAccessSchema = z.object({
  planId: z.uuid(),
  modules: z.array(z.string()).max(200),
  /** Set after the admin has seen which garages lose a module. */
  acknowledge: z.boolean().default(false),
});
export type PlanAccessInput = z.input<typeof planAccessSchema>;

/** Known module keys, always-on modules added, duplicates dropped, in registry order. */
export function normalisePlanModules(keys: readonly string[]): ModuleKey[] {
  const set = new Set<string>([...keys.filter(isModuleKey), ...ALWAYS_ON]);
  return [...set].filter(isModuleKey).sort();
}

// ---------- Subscriptions ----------

export type SubscriptionStatus = keyof typeof subscriptionStatus;

/** Statuses that bring in money for MRR. A trial isn't revenue yet. */
const PAYING = new Set(["active", "past_due"]);

/**
 * Monthly recurring revenue of one subscription, in paise. Uses the agreed price for the period
 * when set (monthly as is, yearly ÷ 12), else the plan's list price (priceYearly is already
 * per month). null = contact-sales plan with no agreed price.
 */
export function subscriptionMrr(
  sub: { status: string; cycle: BillingCycle; price: number | null },
  planPrices: { priceMonthly: number | null; priceYearly: number | null },
): number | null {
  if (!PAYING.has(sub.status) || sub.cycle === "infinite") return 0;
  if (sub.price != null) return sub.cycle === "yearly" ? Math.round(sub.price / 12) : sub.price;
  return sub.cycle === "yearly" ? planPrices.priceYearly : planPrices.priceMonthly;
}

export const SUBSCRIPTION_FILTERS = {
  status: ["live", "trialing", "active", "past_due", "cancelled", "expired", "all"] as const,
  cycle: BILLING_CYCLES,
};

export function parseSubscriptionFilters(sp: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  const status = one(sp.status);
  const cycle = one(sp.cycle);
  const planId = one(sp.plan);
  return {
    status: (SUBSCRIPTION_FILTERS.status as readonly string[]).includes(status ?? "") ? (status as (typeof SUBSCRIPTION_FILTERS.status)[number]) : "all",
    cycle: (SUBSCRIPTION_FILTERS.cycle as readonly string[]).includes(cycle ?? "") ? (cycle as BillingCycle) : undefined,
    planId: planId && /^[0-9a-f-]{36}$/i.test(planId) ? planId : undefined,
  };
}
export type SubscriptionFilters = ReturnType<typeof parseSubscriptionFilters>;

/** Rupees for a form field from paise ("" for null). */
export function paiseToInput(paise: number | null): string {
  if (paise == null) return "";
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

/** Percent-off choices for the yearly price in the plan form. */
export const YEARLY_DISCOUNTS = [5, 10, 15, 20, 25, 30, 40, 50] as const;

/** Paise from a rupee form field, or null when blank or not an amount. */
export function inputToPaise(value: string): number | null {
  const clean = value.replace(/[₹,\s]/g, "");
  return /^\d{1,9}(\.\d{1,2})?$/.test(clean) ? rupeesToPaise(clean) : null;
}

/**
 * The yearly per-month price for `percent` off the monthly price, as a form value rounded to
 * whole rupees (₹2,999 at 20% off is ₹2,399). Null when the monthly price isn't an amount yet.
 */
export function discountedYearlyInput(monthly: string, percent: number): string | null {
  const m = inputToPaise(monthly);
  if (m == null) return null;
  return paiseToInput(percent === 0 ? m : Math.round((m * (100 - percent)) / 10_000) * 100);
}

/** The discount choice the two prices match (0 = no discount), or null for a custom yearly price. */
export function matchingYearlyDiscount(monthly: string, yearly: string): number | null {
  const y = inputToPaise(yearly);
  if (y == null) return null;
  for (const p of [0, ...YEARLY_DISCOUNTS]) {
    const expected = discountedYearlyInput(monthly, p);
    if (expected != null && inputToPaise(expected) === y) return p;
  }
  return null;
}
