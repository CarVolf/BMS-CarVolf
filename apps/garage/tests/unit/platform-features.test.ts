import { describe, expect, it } from "vitest";
import { enabledModules } from "@bms-carvolf/authorization/access";
import { groupedModules, overrideSchema, resetSchema } from "@bms-carvolf/core/features/platform/features/schemas";
import { MODULES } from "@bms-carvolf/config/modules";

const GARAGE = "0190a3b4-0000-7000-8000-000000000010";

describe("garage feature overrides", () => {
  it("needs a reason and a module that can be overridden", () => {
    expect(overrideSchema.safeParse({ garageId: GARAGE, moduleKey: "inventory", enabled: true, reason: "Pilot agreed with owner" }).success).toBe(true);
    const noReason = overrideSchema.safeParse({ garageId: GARAGE, moduleKey: "inventory", enabled: true, reason: " " });
    expect(noReason.error?.issues[0]?.path).toEqual(["reason"]);
    expect(overrideSchema.safeParse({ garageId: GARAGE, moduleKey: "settings", enabled: false, reason: "Not allowed" }).success).toBe(false);
    expect(overrideSchema.safeParse({ garageId: GARAGE, moduleKey: "teleport", enabled: true, reason: "Unknown module" }).success).toBe(false);
    expect(resetSchema.safeParse({ garageId: GARAGE, moduleKey: "dashboard" }).success).toBe(false);
  });

  it("matches the access maths: overrides switch plan modules on or off, always-on stays", () => {
    const plan = ["check_in", "inventory"];
    expect(enabledModules({ planModules: plan, overrides: [{ moduleKey: "qc", enabled: true }], products: [] })).toContain("qc");
    expect(enabledModules({ planModules: plan, overrides: [{ moduleKey: "inventory", enabled: false }], products: [] })).not.toContain("inventory");
    expect(enabledModules({ planModules: [], overrides: [{ moduleKey: "settings", enabled: false }], products: [] })).toContain("settings");
  });

  it("groups every module exactly once", () => {
    const keys = groupedModules().flatMap((g) => g.modules.map((m) => m.key));
    expect(keys.sort()).toEqual(MODULES.map((m) => m.key).sort());
  });
});
