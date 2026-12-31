import { describe, expect, it } from "vitest";
import { MODULE_KEYS } from "../src/modules";
import { effectiveProducts, MODULE_PRODUCTS, moduleInProducts, PRODUCT_KEYS, productsMissingFromPlan } from "../src/products";

describe("product registry", () => {
  it("classifies every module explicitly using only released products", () => {
    expect(Object.keys(MODULE_PRODUCTS).sort()).toEqual([...MODULE_KEYS].sort());
    for (const owners of Object.values(MODULE_PRODUCTS)) for (const owner of owners) expect(PRODUCT_KEYS).toContain(owner);
  });
  it("distinguishes inheritance, empty selection and narrowing without granting products", () => {
    expect(effectiveProducts(["garage", "inventory"], null)).toEqual(["garage", "inventory"]);
    expect(effectiveProducts(["garage", "inventory"], [])).toEqual([]);
    expect(effectiveProducts(["garage"], ["inventory"])).toEqual([]);
    expect(effectiveProducts(["garage", "body_shop"], null)).toEqual(["garage"]);
  });
  it("keeps shared modules and requires an owner for operational modules", () => {
    expect(moduleInProducts("invoices", [])).toBe(true);
    expect(moduleInProducts("job_sheets", ["inventory"])).toBe(false);
    expect(moduleInProducts("inventory", ["inventory"])).toBe(true);
  });
  it("names the chosen lines a plan has no module for", () => {
    expect(productsMissingFromPlan(["garage", "inventory"], ["job_sheets", "payments"])).toEqual(["inventory"]);
    expect(productsMissingFromPlan(["garage"], ["job_sheets", "payments"])).toEqual([]);
    expect(productsMissingFromPlan(["inventory"], ["inventory", "not_a_module"])).toEqual([]);
  });
});
