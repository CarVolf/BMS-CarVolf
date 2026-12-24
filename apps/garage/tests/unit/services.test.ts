import { describe, expect, it } from "vitest";
import { garageServiceSchema, renameCategorySchema, timeForForm } from "@bms-carvolf/core/features/services/schemas";

const base = { name: "Wheel Alignment", category: "Mechanical", sacCode: "9987", price: "799", minutes: "45", taxRate: "1800" };

describe("garage service form", () => {
  it("cleans up what was typed and leaves an empty category or SAC out", () => {
    expect(garageServiceSchema.parse({ ...base, name: "  Wheel   Alignment ", category: "  Car   Care " })).toMatchObject({ name: "Wheel Alignment", category: "Car Care", sacCode: "9987", taxRate: 1800, minutes: 45, isActive: true });
    expect(garageServiceSchema.parse({ ...base, category: " ", sacCode: "" })).toMatchObject({ category: null, sacCode: null });
  });

  it("names every field that is wrong", () => {
    const bad = garageServiceSchema.safeParse({ name: "", category: "x".repeat(61), sacCode: "99", price: "12.345", minutes: "", taxRate: "1700" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(new Set(bad.error.issues.map((i) => i.path[0]))).toEqual(new Set(["name", "category", "sacCode", "price", "minutes", "taxRate"]));
  });

  it("takes the time in minutes or hours and stores minutes", () => {
    expect(garageServiceSchema.parse({ ...base, minutes: "2", timeUnit: "hr" }).minutes).toBe(120);
    expect(garageServiceSchema.parse({ ...base, minutes: "1.5", timeUnit: "hr" }).minutes).toBe(90);
    expect(garageServiceSchema.parse({ ...base, minutes: "0.35", timeUnit: "hr" }).minutes).toBe(21);
    expect(garageServiceSchema.safeParse({ ...base, minutes: "2" }).success).toBe(false); // under 5 minutes
    expect(garageServiceSchema.safeParse({ ...base, minutes: "241", timeUnit: "hr" }).success).toBe(false);
    expect(garageServiceSchema.safeParse({ ...base, minutes: "1.5" }).success).toBe(false); // whole minutes only
    expect(timeForForm(120)).toEqual({ minutes: "2", timeUnit: "hr" });
    expect(timeForForm(90)).toEqual({ minutes: "90", timeUnit: "min" });
  });

  it("needs a new name to rename a category", () => {
    expect(renameCategorySchema.safeParse({ from: "Mechanical", to: "  " }).success).toBe(false);
    expect(renameCategorySchema.parse({ from: "Mechanical", to: " Car  Care " })).toEqual({ from: "Mechanical", to: "Car Care" });
  });
});
