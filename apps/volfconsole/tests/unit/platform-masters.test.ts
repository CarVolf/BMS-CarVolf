import { describe, expect, it } from "vitest";
import {
  bodyTypeLabel,
  bulkResetSchema,
  makeSchema,
  modelSchema,
  optionCodeFrom,
  paiseToRupeesInput,
  partCategorySchema,
  rupeesInputToPaise,
  serviceSchema,
  timeForForm,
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

  it("validates a service", () => {
    const ok = serviceSchema.safeParse({ categoryId: ID, name: "  Wheel   alignment ", description: "", sacCode: "9987", price: "799", minutes: "45", taxRate: "1800", status: "active" });
    expect(ok.success && ok.data).toMatchObject({ name: "Wheel alignment", description: null, sacCode: "9987", taxRate: 1800 });
    const bad = serviceSchema.safeParse({ categoryId: "x", name: "", sacCode: "99", price: "12.345", minutes: "", taxRate: "1700", status: "gone" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(new Set(bad.error.issues.map((i) => i.path[0]))).toEqual(new Set(["categoryId", "name", "sacCode", "price", "minutes", "taxRate", "status"]));
  });

  it("takes the service time in minutes or hours and stores minutes", () => {
    const base = { categoryId: ID, name: "Wheel alignment", description: "", sacCode: "9987", price: "799", taxRate: "1800", status: "active" };
    expect(serviceSchema.parse({ ...base, minutes: "45" }).minutes).toBe(45); // minutes by default
    expect(serviceSchema.parse({ ...base, minutes: "2", timeUnit: "hr" }).minutes).toBe(120);
    expect(serviceSchema.parse({ ...base, minutes: "1.5", timeUnit: "hr" }).minutes).toBe(90);
    expect(serviceSchema.parse({ ...base, minutes: "0.25", timeUnit: "hr" }).minutes).toBe(15);
    const short = serviceSchema.safeParse({ ...base, minutes: "2" });
    expect(!short.success && short.error.issues[0]).toMatchObject({ path: ["minutes"], message: expect.stringMatching(/between 5 minutes and 240 hours/) });
    expect(serviceSchema.safeParse({ ...base, minutes: "241", timeUnit: "hr" }).success).toBe(false);
    expect(serviceSchema.safeParse({ ...base, minutes: "1.5", timeUnit: "min" }).success).toBe(false); // whole minutes only
    expect(timeForForm(120)).toEqual({ minutes: "2", timeUnit: "hr" });
    expect(timeForForm(90)).toEqual({ minutes: "90", timeUnit: "min" });
    expect(timeForForm(45)).toEqual({ minutes: "45", timeUnit: "min" });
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

  it("needs garages and a field for a bulk reset", () => {
    expect(bulkResetSchema.safeParse({ serviceId: ID, garageIds: [], fields: ["price"] }).success).toBe(false);
    expect(bulkResetSchema.safeParse({ serviceId: ID, garageIds: [ID], fields: [] }).success).toBe(false);
    expect(bulkResetSchema.safeParse({ serviceId: ID, garageIds: [ID], fields: ["price", "minutes"] }).success).toBe(true);
  });
});
