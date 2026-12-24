import { describe, expect, it } from "vitest";
import {
  bodyTypeLabel,
  makeSchema,
  modelSchema,
  optionCodeFrom,
  paiseToRupeesInput,
  partCategorySchema,
  rupeesInputToPaise,
  stateSchema,
  variantSchema,
} from "@bms-carvolf/core/features/platform/masters/schemas";

const ID = "01968f1e-7a2b-7c3d-8e4f-5a6b7c8d9e0f";

describe("master schemas", () => {
  it("converts rupees to paise with integer maths", () => {
    expect(rupeesInputToPaise("1,499.50")).toBe(149950);
    expect(rupeesInputToPaise("10")).toBe(1000);
    expect(rupeesInputToPaise("0.5")).toBe(50);
    expect(rupeesInputToPaise("0.07")).toBe(7);
    expect(rupeesInputToPaise("1234567.89")).toBe(123456789);
    expect(paiseToRupeesInput(149950)).toBe("1499.50");
    expect(paiseToRupeesInput(100000)).toBe("1000");
  });

  it("normalises state codes and checks the GST code", () => {
    expect(stateSchema.parse({ name: "Rajasthan", code: "rj", gstCode: "08", isUnionTerritory: false }).code).toBe("RJ");
    expect(stateSchema.safeParse({ name: "Rajasthan", code: "RJ1", gstCode: "8", isUnionTerritory: false }).success).toBe(false);
    expect(stateSchema.safeParse({ name: "Rajasthan", code: "RJ", gstCode: "00", isUnionTerritory: false }).success).toBe(false);
  });

  it("validates vehicle masters", () => {
    expect(makeSchema.parse({ name: "Tata Motors", segment: "mass_market", country: "", status: "active" }).country).toBeNull();
    expect(modelSchema.parse({ makeId: ID, name: "Nexon", bodyType: "suv", launchYear: "2017", status: "active" })).toMatchObject({ bodyType: "suv", launchYear: 2017 });
    expect(modelSchema.safeParse({ makeId: ID, name: "Nexon", bodyType: "spaceship", launchYear: "17", status: "active" }).success).toBe(false);
    expect(variantSchema.parse({ modelId: ID, name: "XZ+", fuel: "diesel", transmission: "amt", engineCc: "1497", status: "upcoming" }).engineCc).toBe(1497);
    // The schema checks the code's shape; whether it is in the fuel list is checked on the server.
    expect(variantSchema.safeParse({ modelId: ID, name: "XZ+", fuel: "Steam Engine", transmission: "amt", engineCc: "", status: "active" }).success).toBe(false);
    expect(optionCodeFrom("Plug-in Hybrid")).toBe("plug_in_hybrid");
    expect(optionCodeFrom("  e-CVT ")).toBe("e_cvt");
    expect(bodyTypeLabel("luxury suv")).toBe("Luxury SUV");
    expect(bodyTypeLabel("sports car")).toBe("Sports Car");
    expect(bodyTypeLabel(null)).toBe("—");
  });

  it("accepts an empty part category rate and rejects short HSN codes", () => {
    expect(partCategorySchema.parse({ name: "Filters", hsnCode: "", defaultTaxRate: "" })).toEqual({ name: "Filters", hsnCode: null, defaultTaxRate: null });
    expect(partCategorySchema.safeParse({ name: "Filters", hsnCode: "84", defaultTaxRate: "1800" }).success).toBe(false);
  });
});
