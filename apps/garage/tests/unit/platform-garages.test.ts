import { describe, expect, it } from "vitest";
import {
  bestYearlySaving,
  cycleFor,
  neverEnds,
  offersCycle,
  planCycles,
  classifySwitch,
  daysUntil,
  downgradeRefusal,
  garageStatusFor,
  limitBreaches,
  monthlyEquivalent,
  periodEnd,
  periodPrice,
  yearlySavingPercent,
  type Usage,
} from "@bms-carvolf/core/features/subscription/rules";
import { garageStatusSchema, parseGarageFilters, provisionSchema, type ProvisionInput } from "@bms-carvolf/core/features/platform/garages/schemas";
import { gstinChecksumValid } from "@bms-carvolf/core/lib/validation";

const pro = { priceMonthly: 2999_00, priceYearly: 2490_00 };
const business = { priceMonthly: 4999_00, priceYearly: 4150_00 };
const free = { priceMonthly: 0, priceYearly: 0 };
const enterprise = { priceMonthly: null, priceYearly: null };

describe("plan prices", () => {
  it("treats the yearly price as per month, billed for 12", () => {
    expect(monthlyEquivalent(pro, "yearly")).toBe(2490_00);
    expect(periodPrice(pro, "yearly")).toBe(29880_00);
    expect(periodPrice(pro, "monthly")).toBe(2999_00);
    expect(periodPrice(enterprise, "yearly")).toBeNull();
  });

  it("offers one cycle on a monthly or yearly plan and both on an older plan", () => {
    expect(planCycles({ billingCycle: "yearly" })).toEqual(["yearly"]);
    expect(planCycles({ billingCycle: null })).toEqual(["monthly", "yearly"]);
    expect(offersCycle({ billingCycle: "monthly" }, "yearly")).toBe(false);
    expect(offersCycle({ billingCycle: null }, "infinite")).toBe(false);
    expect(cycleFor({ billingCycle: "yearly" }, "monthly")).toBe("yearly");
    expect(cycleFor({ billingCycle: null }, "yearly")).toBe("yearly");
  });

  it("makes an infinite plan free, without an end, and left only through CarVolf", () => {
    const none = { priceMonthly: null, priceYearly: null };
    expect(periodPrice(none, "infinite")).toBe(0);
    expect(neverEnds(periodEnd(new Date(), "infinite"))).toBe(true);
    expect(neverEnds(periodEnd(new Date(), "yearly"))).toBe(false);
    expect(classifySwitch({ planId: "internal", cycle: "infinite", prices: none }, { planId: "free", prices: free }, "monthly")).toBe("request");
  });

  it("computes the yearly saving from the prices, not a fixed 17%", () => {
    expect(yearlySavingPercent(pro)).toBe(17);
    expect(yearlySavingPercent(business)).toBe(17);
    expect(yearlySavingPercent({ priceMonthly: 1000_00, priceYearly: 750_00 })).toBe(25);
    expect(yearlySavingPercent(free)).toBeNull();
    expect(yearlySavingPercent(enterprise)).toBeNull();
    expect(bestYearlySaving([free, pro, { priceMonthly: 1000_00, priceYearly: 750_00 }])).toBe(25);
    expect(bestYearlySaving([free, enterprise])).toBeNull();
  });

  it("ends periods a calendar month or year later", () => {
    const start = new Date("2027-01-31T10:00:00Z");
    expect(periodEnd(start, "monthly").toISOString().slice(0, 10)).toBe("2027-02-28");
    expect(periodEnd(start, "yearly").toISOString().slice(0, 10)).toBe("2028-01-31");
    expect(daysUntil(new Date("2027-01-15T00:00:00Z"), new Date("2027-01-01T00:00:00Z"))).toBe(14);
  });
});

describe("classifySwitch", () => {
  const onPro = { planId: "pro", cycle: "monthly" as const, prices: pro };
  it("applies cheaper plans now and sends upgrades to CarVolf", () => {
    expect(classifySwitch(onPro, { planId: "pro", prices: pro }, "monthly")).toBe("same");
    expect(classifySwitch(onPro, { planId: "free", prices: free }, "monthly")).toBe("immediate");
    expect(classifySwitch(onPro, { planId: "biz", prices: business }, "monthly")).toBe("request");
    expect(classifySwitch(onPro, { planId: "ent", prices: enterprise }, "monthly")).toBe("request");
  });
  it("treats monthly → yearly as a payment, yearly → cheaper monthly as immediate", () => {
    expect(classifySwitch(onPro, { planId: "pro", prices: pro }, "yearly")).toBe("request");
    const onBizYearly = { planId: "biz", cycle: "yearly" as const, prices: business };
    expect(classifySwitch(onBizYearly, { planId: "pro", prices: pro }, "monthly")).toBe("immediate");
    expect(classifySwitch(onBizYearly, { planId: "biz", prices: business }, "monthly")).toBe("request");
  });
  it("lets a garage with no plan start free, everything else is a request", () => {
    expect(classifySwitch(null, { planId: "free", prices: free }, "monthly")).toBe("immediate");
    expect(classifySwitch(null, { planId: "pro", prices: pro }, "monthly")).toBe("request");
  });
});

describe("limits", () => {
  const usage: Usage = { branches: 2, staff: 3, vehicles: 120, customers: 80, vehiclesThisMonth: 30, jobSheetsThisMonth: 20 };
  it("lists each limit the usage is over", () => {
    expect(limitBreaches(usage, { maxBranches: 1, maxStaff: 2, maxVehiclesPerMonth: 25 })).toEqual([
      "2 active branches (limit 1)",
      "3 active staff (limit 2)",
      "30 vehicles checked in this month (limit 25)",
    ]);
    expect(limitBreaches(usage, { maxBranches: null, maxStaff: null, maxVehiclesPerMonth: null })).toEqual([]);
    expect(limitBreaches(usage, { maxBranches: 2, maxStaff: 3, maxVehiclesPerMonth: 30 })).toEqual([]);
    expect(downgradeRefusal("Free", ["3 active staff (limit 2)"])).toMatch(/^Can't move to Free: the garage has 3 active staff \(limit 2\)/);
  });
  it("maps a subscription to the garage status", () => {
    expect(garageStatusFor({ status: "trialing" })).toBe("trial");
    expect(garageStatusFor({ status: "active" })).toBe("active");
    expect(garageStatusFor(null)).toBe("active");
  });
});

function validGstin(stateCode: string): string {
  const base = `${stateCode}ABCDE1234F1Z`;
  for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (gstinChecksumValid(base + c)) return base + c;
  throw new Error("no checksum");
}

const input = (over: Partial<ProvisionInput> = {}): ProvisionInput => ({
  basic: {
    name: "Shree Ganesh Motors",
    code: "",
    type: "independent",
    gstin: validGstin("08"),
    email: "Workshop@Example.test",
    phone: "0141 2345678",
    addressLine1: "Plot 14, Tonk Road",
    stateId: "0190a1b2-0000-7000-8000-000000000001",
    cityId: "",
    pincode: "302015",
  },
  team: { owner: { name: "Mahesh Sharma", email: "Mahesh@Example.test", phone: "98290 12345" }, members: [] },
  plan: { planId: "0190a1b2-0000-7000-8000-000000000002", cycle: "monthly", startTrial: true },
  preferences: { requiresApproval: false },
  ...over,
});

describe("provisionSchema", () => {
  it("normalises the owner email and phone and leaves an empty code for the default", () => {
    const r = provisionSchema.parse(input());
    expect(r.team.owner.email).toBe("mahesh@example.test");
    expect(r.team.owner.phone).toBe("+919829012345");
    expect(r.basic.code).toBeUndefined();
    expect(r.basic.phone).toBe("+911412345678");
  });

  it("requires the garage's email and phone, and the owner's email and mobile", () => {
    const bad = provisionSchema.safeParse(
      input({ basic: { ...input().basic, email: "", phone: "" }, team: { owner: { name: "Mahesh Sharma", email: "", phone: "" }, members: [] } }),
    );
    const paths = bad.error!.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["basic.email", "basic.phone", "team.owner.email", "team.owner.phone"]));
    expect(provisionSchema.parse(input()).basic.email).toBe("workshop@example.test");
  });

  it("rejects a bad garage code, a bad GSTIN and repeated emails", () => {
    const bad = provisionSchema.safeParse(
      input({
        basic: { ...input().basic, code: "a b", gstin: validGstin("08").slice(0, 14) + (validGstin("08").endsWith("0") ? "1" : "0") },
        team: {
          owner: { name: "Mahesh Sharma", email: "mahesh@example.test", phone: "9829012345" },
          members: [{ name: "Ravi", email: "MAHESH@example.test", phone: "", roleKey: "technician" }],
        },
      }),
    );
    expect(bad.success).toBe(false);
    const paths = bad.error!.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["basic.code", "basic.gstin", "team.members.0.email"]));
  });

  it("defaults to both product lines, needs at least one and drops repeats", () => {
    expect(provisionSchema.parse(input()).products).toEqual(["garage", "inventory"]);
    expect(provisionSchema.parse(input({ products: ["inventory", "inventory"] })).products).toEqual(["inventory"]);
    expect(provisionSchema.safeParse(input({ products: [] })).error!.issues[0]!.path).toEqual(["products"]);
    expect(provisionSchema.safeParse(input({ products: ["used_cars"] as never })).success).toBe(false);
  });

  it("requires a reason to block a garage but not to activate it", () => {
    expect(garageStatusSchema.safeParse({ status: "inactive", reason: "" }).success).toBe(false);
    expect(garageStatusSchema.safeParse({ status: "suspended", reason: "Dues unpaid since August" }).success).toBe(true);
    expect(garageStatusSchema.safeParse({ status: "active" }).success).toBe(true);
  });

  it("reads list filters from the URL and drops junk", () => {
    expect(parseGarageFilters(new URLSearchParams("status=pending&plan=nope&q=%20ganesh%20"))).toEqual({ q: "ganesh", status: "pending", archived: false, planId: undefined, cityId: undefined });
    expect(parseGarageFilters({ status: "deleted" }).status).toBeUndefined();
    // status=archived switches the list to archived garages; it isn't a garage status.
    expect(parseGarageFilters({ status: "archived" })).toMatchObject({ status: undefined, archived: true });
  });
});
