import { describe, expect, it } from "vitest";
import { basePartName, PART_NAME_MAX, partNameWithModels } from "@bms-carvolf/core/features/inventory/parts/part-name";

const known = new Set(["Volkswagen Polo", "Volkswagen Vento", "Maruti Swift"]);

describe("partNameWithModels", () => {
  it("adds the compatible models, sorted", () => {
    expect(partNameWithModels("Oil Filter", ["Volkswagen Vento", "Volkswagen Polo"], known)).toBe("Oil Filter - (Volkswagen Polo, Volkswagen Vento)");
  });

  it("leaves a universal part's name alone", () => {
    expect(partNameWithModels("Engine Oil 5W-30", [], known)).toBe("Engine Oil 5W-30");
  });

  it("replaces the models group on edit instead of adding a second one", () => {
    const saved = partNameWithModels("Oil Filter", ["Volkswagen Polo"], known);
    expect(partNameWithModels(saved, ["Volkswagen Polo", "Maruti Swift"], known)).toBe("Oil Filter - (Maruti Swift, Volkswagen Polo)");
    expect(partNameWithModels(saved, [], known)).toBe("Oil Filter");
    expect(partNameWithModels(saved, ["Volkswagen Polo"], known)).toBe(saved);
  });

  it("keeps a bracket that isn't a model list", () => {
    expect(basePartName("Brake pads - (front)", known)).toBe("Brake pads - (front)");
    expect(partNameWithModels("Brake pads - (front)", ["Maruti Swift"], known)).toBe("Brake pads - (front) - (Maruti Swift)");
  });

  it("stays within the name limit, counting the rest as +N more", () => {
    const labels = Array.from({ length: 40 }, (_, i) => `Make ${String(i).padStart(2, "0")} Model`);
    const all = new Set(labels);
    const name = partNameWithModels("Oil Filter", labels, all);
    expect(name.length).toBeLessThanOrEqual(PART_NAME_MAX);
    expect(name).toMatch(/^Oil Filter - \(Make 00 Model, .*, \+\d+ more\)$/);
    expect(partNameWithModels(name, labels, all)).toBe(name);
  });
});
