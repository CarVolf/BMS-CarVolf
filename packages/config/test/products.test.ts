import { describe, expect, it } from "vitest";
import { MODULE_KEYS } from "../src/modules";
import { ASSIGNABLE_PRODUCTS, DEFAULT_PRODUCTS, effectiveProducts, JOB_PRODUCT_KEYS, jobProducts, MODULE_PRODUCTS, moduleInProducts, PRODUCT_KEYS, productsMissingFromPlan } from "../src/products";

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
  it("knows which lines use job cards", () => {
    expect(jobProducts(["inventory", "detailing", "garage"])).toEqual(["garage", "detailing"]);
    expect(jobProducts(["inventory"])).toEqual([]);
    expect(JOB_PRODUCT_KEYS[0]).toBe("garage"); // the column's default
  });
  it("holds Detailing Studio back from new assignments but honours a business that has it", () => {
    expect(ASSIGNABLE_PRODUCTS.map((p) => p.key)).toEqual(["garage", "inventory"]);
    expect(DEFAULT_PRODUCTS).toEqual(["garage", "inventory"]);
    expect(effectiveProducts(["garage", "detailing"], null)).toEqual(["garage", "detailing"]);
    expect(moduleInProducts("job_services", ["detailing"])).toBe(true);
    expect(moduleInProducts("inventory", ["detailing"])).toBe(false);
  });
});
