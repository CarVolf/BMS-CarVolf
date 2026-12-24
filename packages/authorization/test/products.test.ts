import { describe, expect, it } from "vitest";
import { can, enabledModules, garageModules } from "../src/access";
import { MODULE_KEYS } from "@bms-carvolf/config/modules";

describe("product entitlement intersection", () => {
  it("preserves all existing access when both products are enabled", () => {
    expect(enabledModules(MODULE_KEYS, [], ["garage", "inventory"])).toEqual(enabledModules(MODULE_KEYS));
  });
  it("cannot bypass a disabled product with an override or role right", () => {
    const modules = enabledModules(["customers"], [{ moduleKey: "job_sheets", enabled: true }], ["inventory"]);
    expect(can({ modules, permissions: { job_sheets: ["view", "create"] } }, "job_sheets", "create")).toBe(false);
    expect(modules).toContain("customers");
  });
  it("does not grant modules merely by enabling a product", () => {
    expect(enabledModules([], [], ["inventory"])).not.toContain("inventory");
    expect(enabledModules([], [{ moduleKey: "inventory", enabled: true }], ["inventory"])).toContain("inventory");
  });
  it("still respects workflow switches and empty branch products", () => {
    expect(garageModules(MODULE_KEYS, [], { qc: true }, ["inventory"])).not.toContain("qc");
    expect(garageModules(MODULE_KEYS, [], {}, ["garage"])).not.toContain("qc");
    expect(garageModules(MODULE_KEYS, [], { qc: true }, [])).not.toContain("inventory");
  });
});
