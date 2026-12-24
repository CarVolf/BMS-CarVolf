import { describe, expect, it } from "vitest";
import { ALWAYS_ON } from "@bms-carvolf/config/modules";
import { addonSchema, discountedYearlyInput, matchingYearlyDiscount, normalisePlanModules, paiseToInput, parseSubscriptionFilters, planFormSchema, planSchema, subscriptionMrr, normalisePlanCycle, type PlanInput } from "@bms-carvolf/core/features/platform/plans/schemas";

const form = (over: Partial<PlanInput> = {}): PlanInput => ({
  code: "Growth",
  name: "Growth",
  description: "",
  billingCycle: "",
  priceMonthly: "2,999",
  priceYearly: "2490.50",
  maxBranches: "",
  maxStaff: "15",
  maxVehiclesPerMonth: "500",
  trialDays: "14",
  sortOrder: "4",
  isPopular: false,
  isPublic: true,
  isActive: true,
  addonIds: [],
  ...over,
});

describe("plan form", () => {
  it("turns rupees into paise and blanks into null", () => {
    expect(planSchema.parse(form())).toMatchObject({
      code: "growth",
      description: null,
      priceMonthly: 2999_00,
      priceYearly: 2490_50,
      maxBranches: null,
      maxStaff: 15,
      trialDays: 14,
    });
    expect(planSchema.parse(form({ priceMonthly: "", priceYearly: "" }))).toMatchObject({ priceMonthly: null, priceYearly: null });
  });

  it("keeps only the price of the cycle the plan is sold on", () => {
    const saved = (billingCycle: PlanInput["billingCycle"]) => normalisePlanCycle(planSchema.parse(form({ billingCycle })));
    expect(saved("monthly")).toMatchObject({ billingCycle: "monthly", priceMonthly: 2999_00, priceYearly: null });
    expect(saved("yearly")).toMatchObject({ billingCycle: "yearly", priceMonthly: null, priceYearly: 2490_50 });
    expect(saved("")).toMatchObject({ billingCycle: null, priceMonthly: 2999_00, priceYearly: 2490_50 });
    // Infinite plans are internal whatever the form sent.
    expect(saved("infinite")).toMatchObject({ billingCycle: "infinite", priceMonthly: null, priceYearly: null, trialDays: 0, isPublic: false, isPopular: false });
    expect(planSchema.safeParse(form({ billingCycle: "weekly" as never })).success).toBe(false);
  });

  it("rejects bad codes, prices and limits", () => {
    const issues = (over: Partial<PlanInput>) => planSchema.safeParse(form(over)).error?.issues.map((i) => i.path[0]);
    expect(issues({ code: "9lives" })).toEqual(["code"]);
    expect(issues({ priceMonthly: "29.999" })).toEqual(["priceMonthly"]);
    expect(issues({ maxStaff: "0" })).toEqual(["maxStaff"]);
    expect(issues({ trialDays: "120" })).toEqual(["trialDays"]);
  });

  it("keeps the ticked add-ons apart from the plan's own fields", () => {
    const id = "0b7c4d1e-2f3a-4b5c-8d6e-7f8091a2b3c4";
    expect(planFormSchema.parse(form({ addonIds: [id] })).addonIds).toEqual([id]);
    expect(planSchema.parse(form({ addonIds: [id] }))).not.toHaveProperty("addonIds");
    expect(planFormSchema.safeParse(form({ addonIds: ["not-an-id"] })).success).toBe(false);
  });

  it("requires an add-on price and a known unit", () => {
    expect(addonSchema.parse({ code: "extra_branch", name: "Extra Branch", unit: "branch", price: "999", isActive: true })).toMatchObject({ price: 999_00 });
    expect(addonSchema.safeParse({ code: "extra_branch", name: "Extra Branch", unit: "branch", price: "", isActive: true }).success).toBe(false);
    expect(addonSchema.safeParse({ code: "extra_branch", name: "Extra Branch", unit: "litre", price: "10", isActive: true }).success).toBe(false);
  });

  it("formats paise back into the rupee field", () => {
    expect(paiseToInput(2999_00)).toBe("2999");
    expect(paiseToInput(2490_50)).toBe("2490.50");
    expect(paiseToInput(null)).toBe("");
  });

  it("fills the yearly price from a percent off the monthly price, in whole rupees", () => {
    expect(discountedYearlyInput("2999", 20)).toBe("2399");
    expect(discountedYearlyInput("₹1,499", 15)).toBe("1274");
    expect(discountedYearlyInput("2999.50", 0)).toBe("2999.50");
    expect(discountedYearlyInput("", 20)).toBeNull();
    expect(discountedYearlyInput("abc", 20)).toBeNull();
  });

  it("recognises which discount the prices match, else custom", () => {
    expect(matchingYearlyDiscount("2999", "2399")).toBe(20);
    expect(matchingYearlyDiscount("2999", "2999")).toBe(0);
    expect(matchingYearlyDiscount("2999", "2490")).toBeNull();
    expect(matchingYearlyDiscount("2999", "")).toBeNull();
    expect(matchingYearlyDiscount("", "2399")).toBeNull();
  });
});

describe("plan access", () => {
  it("keeps known modules, adds always-on ones and drops duplicates", () => {
    const out = normalisePlanModules(["inventory", "inventory", "teleport", "qc"]);
    expect(out).toEqual(expect.arrayContaining(["inventory", "qc", ...ALWAYS_ON]));
    expect(out).not.toContain("teleport");
    expect(new Set(out).size).toBe(out.length);
  });
});

describe("MRR", () => {
  const prices = { priceMonthly: 2999_00, priceYearly: 2490_00 };

  it("uses the agreed price: monthly as is, yearly divided by 12", () => {
    expect(subscriptionMrr({ status: "active", cycle: "monthly", price: 2999_00 }, prices)).toBe(2999_00);
    expect(subscriptionMrr({ status: "active", cycle: "yearly", price: 2490_00 * 12 }, prices)).toBe(2490_00);
    expect(subscriptionMrr({ status: "past_due", cycle: "yearly", price: 1_00_000_00 }, prices)).toBe(Math.round(1_00_000_00 / 12));
  });

  it("counts an infinite subscription as no revenue", () => {
    expect(subscriptionMrr({ status: "active", cycle: "infinite", price: null }, { priceMonthly: null, priceYearly: null })).toBe(0);
  });

  it("falls back to the plan's list price (yearly is already per month)", () => {
    expect(subscriptionMrr({ status: "active", cycle: "yearly", price: null }, prices)).toBe(2490_00);
    expect(subscriptionMrr({ status: "active", cycle: "monthly", price: null }, { priceMonthly: null, priceYearly: null })).toBeNull();
  });

  it("counts trials and closed subscriptions as zero", () => {
    expect(subscriptionMrr({ status: "trialing", cycle: "monthly", price: 2999_00 }, prices)).toBe(0);
    expect(subscriptionMrr({ status: "cancelled", cycle: "monthly", price: 2999_00 }, prices)).toBe(0);
  });
});

describe("subscription filters", () => {
  it("defaults to all and ignores unknown values", () => {
    expect(parseSubscriptionFilters({})).toEqual({ status: "all", cycle: undefined, planId: undefined });
    expect(parseSubscriptionFilters({ status: "past_due", cycle: "yearly", plan: "0190a3b4-0000-7000-8000-000000000003" })).toEqual({
      status: "past_due",
      cycle: "yearly",
      planId: "0190a3b4-0000-7000-8000-000000000003",
    });
    expect(parseSubscriptionFilters({ status: "x", cycle: "weekly", plan: "1; drop" })).toEqual({ status: "all", cycle: undefined, planId: undefined });
  });
});
