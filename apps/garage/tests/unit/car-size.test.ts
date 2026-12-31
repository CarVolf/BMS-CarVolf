import { describe, expect, it } from "vitest";
import { cleanSizePrices, priceForSize, suggestCarSize } from "@bms-carvolf/core/features/services/car-size";
import { photoArea, photoTitle, splitPoints } from "@bms-carvolf/core/features/job-sheets/photos";
import { BODY_TYPES } from "@bms-carvolf/core/features/platform/masters/schemas";

describe("price by car size", () => {
  const prices = { suv: 1999_00, luxury: 2499_00 };
  it("uses the size's price, else the service's own", () => {
    expect(priceForSize(999_00, prices, "suv")).toBe(1999_00);
    expect(priceForSize(999_00, prices, "hatchback")).toBe(999_00);
    expect(priceForSize(999_00, prices, null)).toBe(999_00);
    expect(priceForSize(999_00, null, "suv")).toBe(999_00);
    expect(priceForSize(999_00, { suv: 0 }, "suv")).toBe(0); // free on purpose
  });
  it("drops unknown sizes and bad amounts from stored prices", () => {
    expect(cleanSizePrices({ luxury: 5, truck: 9, suv: "12", sedan: 1.5 })).toEqual({ luxury: 5 });
    expect(cleanSizePrices({})).toBeNull();
    expect(cleanSizePrices("x")).toBeNull();
  });
  it("suggests a size for every body type in the Vehicle Master, luxury makes first", () => {
    for (const bodyType of BODY_TYPES) expect(suggestCarSize({ bodyType, segment: "mass_market" }), bodyType).not.toBeNull();
    expect(suggestCarSize({ bodyType: "MUV", segment: "mass_market" })).toBe("suv");
    expect(suggestCarSize({ bodyType: "sedan", segment: "luxury" })).toBe("luxury");
    expect(suggestCarSize({ bodyType: null, segment: "mass_market" })).toBeNull();
    expect(suggestCarSize(null)).toBeNull();
  });
});

describe("condition photos", () => {
  it("carry the phase in the title and give the area back", () => {
    expect(photoTitle("before", "Bonnet")).toBe("Before: Bonnet");
    expect(photoArea("Before: Bonnet")).toBe("Bonnet");
    expect(photoArea(photoTitle("after", ""))).toBeNull();
  });
  it("are kept apart from inspection points", () => {
    const r = splitPoints([{ id: 1, phase: null }, { id: 2, phase: "after" }, { id: 3, phase: "before" }]);
    expect([r.checks, r.before, r.after].map((x) => x.map((p) => p.id))).toEqual([[1], [3], [2]]);
  });
});
