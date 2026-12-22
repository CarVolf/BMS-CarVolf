import { describe, expect, it } from "vitest";
import { PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { buildNav } from "@bms-carvolf/config/navigation";
import { DEFAULT_PRODUCTS } from "@bms-carvolf/config/products";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import { garageModules, landingPath, navModules, WORKFLOW_MODULES, type WorkflowSwitches } from "@bms-carvolf/authorization/access";

/*
 * What each default role sees on each default plan. The snapshot was recorded before product
 * lines joined the access rule, so it proves that a business with the default lines kept its
 * sidebar. Update it only when a sidebar is meant to change.
 */
const ALL_STEPS = Object.fromEntries(WORKFLOW_MODULES.map((m) => [m, true])) as WorkflowSwitches;

const modulesFor = (plan: string, workflow: WorkflowSwitches | null) => garageModules({ planModules: PLAN_MODULE_DEFAULTS[plan]!, overrides: [], products: DEFAULT_PRODUCTS, workflow });

function sidebar(plan: string, role: (typeof ROLE_TEMPLATES)[number], workflow: WorkflowSwitches | null) {
  const access = { modules: modulesFor(plan, workflow), permissions: role.permissions };
  return {
    opensOn: landingPath(access),
    menu: buildNav(navModules(access)).flatMap((g) => g.items.map((i) => `${g.label} / ${i.label} ${i.href}`)),
  };
}

describe("sidebar by plan and role", () => {
  for (const plan of Object.keys(PLAN_MODULE_DEFAULTS)) {
    for (const role of ROLE_TEMPLATES) {
      it(`${plan}, ${role.name}`, () => {
        expect(sidebar(plan, role, null)).toMatchSnapshot("workflow steps off");
        expect(sidebar(plan, role, ALL_STEPS)).toMatchSnapshot("workflow steps on");
      });
    }
  }

  it("keeps every module a plan gives", () => {
    for (const plan of Object.keys(PLAN_MODULE_DEFAULTS)) {
      expect([...modulesFor(plan, ALL_STEPS)].sort()).toMatchSnapshot(plan);
    }
  });
});
