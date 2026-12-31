import { describe, expect, it } from "vitest";
import { ALWAYS_ON, MODULE_KEYS, PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { byRoleOrder, ROLE_TEMPLATES, roleTemplate } from "@bms-carvolf/config/role-templates";
import { can, enabledModules, garageModules, landingPath, sanitizePermissions, visibleModules } from "@bms-carvolf/authorization/access";

describe("enabledModules", () => {
  it("adds always-on modules to the plan", () => {
    const mods = enabledModules(["customers"]);
    for (const key of ALWAYS_ON) expect(mods).toContain(key);
  });

  it("lets a garage override switch modules on and off", () => {
    const mods = enabledModules(["customers", "qc"], [
      { moduleKey: "qc", enabled: false },
      { moduleKey: "inventory", enabled: true },
    ]);
    expect(mods).not.toContain("qc");
    expect(mods).toContain("inventory");
  });

  it("leaves a screen on trial off until CarVolf turns it on for the garage, whatever the plan says", () => {
    expect(enabledModules(["customers", "appointments"])).not.toContain("appointments");
    expect(enabledModules(["customers"], [{ moduleKey: "appointments", enabled: true }])).toContain("appointments");
  });

  it("ignores unknown module keys", () => {
    expect(enabledModules(["nope"], [{ moduleKey: "also_nope", enabled: true }])).not.toContain("nope");
  });
});

describe("garageModules", () => {
  const plan = ["check_in", "inspections", "qc", "job_sheets", "delivery"];
  it("leaves Check-In, Inspections and QC off until the garage switches them on", () => {
    const mods = garageModules(plan);
    expect(mods).toContain("job_sheets");
    expect(mods).not.toContain("check_in");
    expect(mods).not.toContain("inspections");
    expect(mods).not.toContain("qc");
    expect(garageModules(plan, [], { qc: true })).toContain("qc");
  });
  it("never switches on a step the plan doesn't include", () => {
    expect(garageModules(["job_sheets"], [], { check_in: true, inspections: true, qc: true })).not.toContain("qc");
    expect(garageModules(["job_sheets"], [{ moduleKey: "qc", enabled: true }], { qc: true })).toContain("qc");
  });
});

describe("can", () => {
  const permissions = { invoices: ["view" as const], inventory: ["view" as const, "edit" as const] };

  it("needs both the module and the right", () => {
    expect(can({ modules: ["invoices"], permissions }, "invoices", "view")).toBe(true);
    expect(can({ modules: ["invoices"], permissions }, "invoices", "edit")).toBe(false);
    expect(can({ modules: [], permissions }, "invoices", "view")).toBe(false);
  });

  it("denies when there is no access at all", () => {
    expect(can(null, "dashboard")).toBe(false);
  });
});

describe("sanitizePermissions", () => {
  it("drops unknown modules and rights", () => {
    expect(sanitizePermissions({ invoices: ["view", "fly"], bogus: ["view"], qc: "view" })).toEqual({ invoices: ["view"] });
    expect(sanitizePermissions(null)).toEqual({});
  });
});

describe("role templates", () => {
  const access = (key: string) => ({ modules: MODULE_KEYS, permissions: roleTemplate(key)!.permissions });

  it("gives Garage Admin every right on every module", () => {
    for (const key of MODULE_KEYS) expect(can(access("garage_admin"), key, "settings")).toBe(true);
  });

  it("keeps technicians out of money and staff", () => {
    const tech = access("technician");
    expect(can(tech, "job_sheets", "edit")).toBe(true);
    expect(can(tech, "invoices")).toBe(false);
    expect(can(tech, "payments")).toBe(false);
    expect(can(tech, "staff")).toBe(false);
  });

  it("lets the CCO bill but not void, or work on job cards", () => {
    const cco = access("cco");
    expect(can(cco, "invoices", "create")).toBe(true);
    expect(can(cco, "payments", "export")).toBe(true);
    expect(can(cco, "invoices", "delete")).toBe(false);
    expect(can(cco, "job_sheets", "create")).toBe(true);
    expect(can(cco, "job_sheets", "edit")).toBe(false);
  });

  it("gives both technician roles the same rights", () => {
    expect(roleTemplate("bodyshop_technician")!.permissions).toEqual(roleTemplate("technician")!.permissions);
  });

  it("orders system roles as the templates do, then the garage's own by name", () => {
    const rows = [
      { key: "store_keeper", name: "Store Keeper", isSystem: false },
      { key: "cco", name: "CCO", isSystem: true },
      { key: "accountant", name: "Accountant", isSystem: false },
      { key: "technician", name: "Technician", isSystem: true },
      { key: "garage_admin", name: "Garage Admin", isSystem: true },
    ];
    expect(rows.sort(byRoleOrder).map((r) => r.name)).toEqual(["Garage Admin", "Technician", "CCO", "Accountant", "Store Keeper"]);
  });

  it("lists the six defaults in order", () => {
    expect(ROLE_TEMPLATES.map((t) => t.name)).toEqual(["Garage Admin", "General Manager", "Technician", "Bodyshop Technician", "Inventory Manager", "CCO"]);
  });

  it("uses only known module keys", () => {
    for (const t of ROLE_TEMPLATES) for (const key of Object.keys(t.permissions)) expect(MODULE_KEYS).toContain(key);
  });
});

describe("plans and navigation", () => {
  it("free plan has the full core loop but not inventory or QC", () => {
    expect(PLAN_MODULE_DEFAULTS.free).toEqual(expect.arrayContaining(["check_in", "job_sheets", "invoices", "delivery"]));
    expect(PLAN_MODULE_DEFAULTS.free).not.toContain("inventory");
    expect(PLAN_MODULE_DEFAULTS.free).not.toContain("qc");
  });

  it("hides later-release modules from navigation", () => {
    const nav = visibleModules({ modules: MODULE_KEYS, permissions: roleTemplate("garage_admin")!.permissions });
    expect(nav.map((m) => m.key)).not.toContain("leads");
    expect(nav.map((m) => m.key)).toContain("job_sheets");
  });
});

describe("landingPath", () => {
  const forRole = (key: string) => landingPath({ modules: MODULE_KEYS, permissions: roleTemplate(key)!.permissions });
  it("sends each role to a screen it can open", () => {
    expect(forRole("garage_admin")).toBe("/overview");
    expect(forRole("technician")).toBe("/job-sheets");
    expect(forRole("bodyshop_technician")).toBe("/job-sheets");
    expect(forRole("cco")).toBe("/overview");
    expect(forRole("inventory_manager")).toBe("/job-sheets");
  });
  it("returns null when nothing is allowed", () => {
    expect(landingPath({ modules: MODULE_KEYS.filter((m) => m !== "attendance"), permissions: {} })).toBeNull();
  });
  it("lands on My Attendance when that is all a role has", () => {
    expect(landingPath({ modules: MODULE_KEYS, permissions: {} })).toBe("/attendance/me");
  });
});
