import { afterEach, describe, expect, it } from "vitest";
import { MODULE_KEYS, PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { buildNav } from "@bms-carvolf/config/navigation";
import { moduleReleased, PRODUCTS } from "@bms-carvolf/config/products";
import { LINE_ROLE_TEMPLATES, ROLE_TEMPLATES, roleTemplate, roleTemplatesFor } from "@bms-carvolf/config/role-templates";
import { can, garageModules, landingPath, navModules } from "@bms-carvolf/authorization/access";

/* Insurance Claims belongs to Body Shop, which isn't open yet: nobody sees it now, and the right people do after. */
const line = PRODUCTS.find((p) => p.key === "body_shop") as { released: boolean };
const release = () => (line.released = true);
afterEach(() => {
  line.released = false;
});

const access = (role: string, products: string[], plan = "professional", branchProducts: string[] = []) => ({
  modules: garageModules({ planModules: PLAN_MODULE_DEFAULTS[plan]!, overrides: [{ moduleKey: "claims", enabled: true }], products, branchProducts, workflow: null }),
  permissions: roleTemplate(role)!.permissions,
});
const menu = (a: ReturnType<typeof access>) => buildNav(navModules(a), a.modules).flatMap((g) => g.items.map((i) => i.label));

describe("Insurance Claims and Body Shop", () => {
  it("opens for nobody before Body Shop is released, even with a row, a plan and an override", () => {
    expect(line.released).toBe(false);
    expect(moduleReleased("claims")).toBe(false);
    expect(MODULE_KEYS.filter((k) => !moduleReleased(k))).toEqual(["claims"]);
    for (const t of [...ROLE_TEMPLATES, ...LINE_ROLE_TEMPLATES]) {
      const a = access(t.key, ["garage", "inventory", "body_shop"]);
      expect(can(a, "claims"), t.name).toBe(false);
      expect(menu(a), t.name).not.toContain("Insurance Claims");
    }
  });

  it("opens after release where the line is on, and at the branches that use it", () => {
    release();
    expect(menu(access("garage_admin", ["garage", "inventory", "body_shop"]))).toContain("Insurance Claims");
    expect(menu(access("garage_admin", ["garage", "inventory"]))).not.toContain("Insurance Claims");
    expect(menu(access("garage_admin", ["garage", "body_shop"], "professional", ["garage"]))).not.toContain("Insurance Claims");
    expect(can(access("manager", ["garage", "body_shop"]), "claims")).toBe(false);
  });

  it("gives the coordinator claims, estimates and invoices, opening on claims", () => {
    release();
    const a = access("insurance_coordinator", ["garage", "inventory", "body_shop"]);
    expect(landingPath(a)).toBe("/claims");
    expect(menu(a)).toEqual(["Insurance Claims", "Estimates", "Payments & Invoices"]);
    expect([can(a, "claims", "create"), can(a, "claims", "delete"), can(a, "claims", "export"), can(a, "estimates", "create")]).toEqual([true, false, false, false]);
  });

  it("starts a business with the coordinator only when it has Body Shop", () => {
    expect(roleTemplatesFor(["garage", "inventory"])).toEqual(ROLE_TEMPLATES);
    expect(roleTemplatesFor(["garage", "body_shop"]).map((t) => t.key)).toContain("insurance_coordinator");
  });
});
