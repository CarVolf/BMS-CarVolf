import { describe, expect, it } from "vitest";
import { ALWAYS_ON, MODULE_KEYS } from "@bms-carvolf/config/modules";
import { DEFAULT_PRODUCTS, isProductKey, moduleInLines, moduleReleased, ownersOf, productDef, productLines, PRODUCTS, SHARED_MODULES } from "@bms-carvolf/config/products";

const owned = [...new Set(PRODUCTS.flatMap((p) => [...p.modules]))];

describe("product line registry", () => {
  it("places every module once: shared, or owned by at least one line", () => {
    expect([...SHARED_MODULES, ...owned].sort()).toEqual([...MODULE_KEYS].sort());
  });

  it("keeps always-on modules shared, so no line can take them away", () => {
    for (const key of ALWAYS_ON) expect(SHARED_MODULES).toContain(key);
  });

  it("has unique keys, and no module twice in one line", () => {
    const keys = PRODUCTS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of PRODUCTS) expect(new Set(p.modules).size, p.key).toBe(p.modules.length);
  });

  // These keys are stored in the database: a failure here means a rename, which loses rows.
  it("keeps its stored keys", () => {
    expect(PRODUCTS.map((p) => p.key)).toEqual(["garage", "inventory", "body_shop", "detailing", "used_cars"]);
  });

  it("covers every released module with the default lines, so today's businesses lose nothing", () => {
    const defaults = DEFAULT_PRODUCTS.flatMap((k) => [...productDef(k).modules]);
    expect([...new Set([...SHARED_MODULES, ...defaults])].sort()).toEqual(MODULE_KEYS.filter(moduleReleased).sort());
    // Only Body Shop brings this one, and nobody can have Body Shop yet.
    expect(MODULE_KEYS.filter((k) => !moduleReleased(k))).toEqual(["claims"]);
  });
});

describe("productLines", () => {
  it("gives the defaults when nothing is stored", () => {
    expect(productLines([])).toEqual(["garage", "inventory"]);
  });

  it("returns only the stored lines, in display order", () => {
    expect(productLines(["inventory"])).toEqual(["inventory"]);
    expect(productLines(["inventory", "garage"])).toEqual(["garage", "inventory"]);
  });

  it("ignores unknown and unreleased lines without falling back to the defaults", () => {
    expect(productLines(["garage", "tyres"])).toEqual(["garage"]);
    const unreleased = PRODUCTS.filter((p) => !p.released).map((p) => p.key);
    expect(productLines(unreleased)).toEqual([]);
  });
});

describe("lookups", () => {
  it("names every line that brings a module", () => {
    expect(ownersOf("estimates")).toEqual(["garage", "body_shop"]);
    expect(ownersOf("inventory")).toEqual(["inventory"]);
    expect(ownersOf("customers")).toEqual([]);
  });

  it("allows a module when it is shared or any of its lines is on", () => {
    expect(moduleInLines("customers", [])).toBe(true);
    expect(moduleInLines("estimates", ["body_shop"])).toBe(true);
    expect(moduleInLines("estimates", ["inventory"])).toBe(false);
    expect(moduleInLines("inventory", ["garage"])).toBe(false);
  });

  it("recognises only registered keys", () => {
    expect(isProductKey("body_shop")).toBe(true);
    expect(isProductKey("Garage")).toBe(false);
  });
});
