import { ALWAYS_ON, isModuleKey, LANDING_ORDER, SCREEN_MODULES, CURRENT_RELEASE, moduleDef, type ModuleDef, type ModuleKey, type Right } from "@bms-carvolf/config/modules";
import { branchLines, moduleInLines, productLines, type ProductKey } from "@bms-carvolf/config/products";
import type { Permissions } from "@bms-carvolf/config/role-templates";

/**
 * Pure access rules, shared by the server (guards) and the UI (navigation, buttons).
 * Effective access = role rights ∩ modules the garage has. Always re-checked on the server.
 */

export type ModuleOverride = { moduleKey: string; enabled: boolean };

/** What decides a garage's modules, as stored. All of it is needed: a caller that forgets one fails typecheck. */
export type GarageModuleSources = {
  planModules: readonly string[];
  overrides: readonly ModuleOverride[];
  /** garage_product keys as stored; none means the default lines (`productLines`). */
  products: readonly string[];
};

/**
 * Modules a garage has: plan modules, then per-garage overrides (on or off), limited to its product
 * lines, plus always-on. Lines come after overrides, so an override can't reopen a line that is off.
 */
export function enabledModules({ planModules, overrides, products }: GarageModuleSources): ModuleKey[] {
  const set = new Set<ModuleKey>(planModules.filter(isModuleKey));
  for (const o of overrides) {
    if (!isModuleKey(o.moduleKey)) continue;
    if (o.enabled) set.add(o.moduleKey);
    else set.delete(o.moduleKey);
  }
  const lines = productLines(products);
  for (const key of set) if (!moduleInLines(key, lines)) set.delete(key);
  for (const key of ALWAYS_ON) set.add(key);
  return [...set];
}

/**
 * Service steps a garage turns on for itself in Settings → Workflow. Off by default: a new
 * garage creates Job Cards directly and completes them without QC. A step can only be
 * switched on if the plan (with overrides and product lines) includes it.
 */
export const WORKFLOW_MODULES = ["check_in", "inspections", "qc"] as const satisfies readonly ModuleKey[];
export type WorkflowModule = (typeof WORKFLOW_MODULES)[number];
export type WorkflowSwitches = Record<WorkflowModule, boolean>;

/**
 * Modules in use at one branch: what the garage has (enabledModules), minus the workflow steps it
 * left off, limited to the branch's product lines. `branchProducts` is that branch's stored
 * branch_product keys; an empty list means every line, which is also the garage-wide answer.
 */
export function garageModules({
  workflow,
  branchProducts,
  ...sources
}: GarageModuleSources & { branchProducts: readonly string[]; workflow?: Partial<WorkflowSwitches> | null }): ModuleKey[] {
  const lines = branchLines(productLines(sources.products), branchProducts);
  return enabledModules(sources)
    .filter((m) => ALWAYS_ON.includes(m) || moduleInLines(m, lines))
    .filter((m) => !(WORKFLOW_MODULES as readonly string[]).includes(m) || workflow?.[m as WorkflowModule] === true);
}

/** Drop unknown modules/rights from stored role JSON so bad data can't grant anything. */
export function sanitizePermissions(raw: unknown): Permissions {
  if (!raw || typeof raw !== "object") return {};
  const out: Permissions = {};
  for (const [key, rights] of Object.entries(raw as Record<string, unknown>)) {
    if (!isModuleKey(key) || !Array.isArray(rights)) continue;
    const valid = rights.filter((r): r is Right =>
      ["view", "create", "edit", "delete", "export", "settings"].includes(r as string),
    );
    if (valid.length) out[key] = [...new Set(valid)];
  }
  return out;
}

export type Access = {
  modules: readonly ModuleKey[];
  permissions: Permissions;
};

export function can(access: Access | null | undefined, module: ModuleKey, right: Right = "view"): boolean {
  if (!access) return false;
  if (!access.modules.includes(module)) return false;
  return access.permissions[module]?.includes(right) ?? false;
}

/**
 * Whether the garage has this module, whatever this person's role allows. For figures and wording
 * that make no sense without it (job counts where there are no job cards); it never opens a
 * screen: use `can` for that.
 */
export function hasModule(access: Access | null | undefined, module: ModuleKey): boolean {
  return Boolean(access?.modules.includes(module));
}

/**
 * Whether a branch uses the lines that bring this module. For choosing or checking a branch other
 * than the current one; `can` answers for the current one. A branch without its lines loaded (system
 * jobs) isn't limited.
 */
export function branchAllows(branch: { products?: readonly ProductKey[] }, module: ModuleKey): boolean {
  return !branch.products || moduleInLines(module, branch.products);
}

/** A feature switch (ModuleDef.feature) the garage has on. Features carry no role rights. */
export function hasFeature(access: Access | null | undefined, feature: ModuleKey): boolean {
  return Boolean(access?.modules.includes(feature));
}

/** Modules the user can open and that are built in the current release, in registry order. */
export function visibleModules(access: Access | null | undefined) {
  return SCREEN_MODULES.filter((m) => m.release <= CURRENT_RELEASE && can(access, m.key, "view"));
}

/**
 * Self-service attendance: anyone in a garage that has the Attendance module checks themselves in
 * and out, sees their own month and applies for leave, whatever their role. Looking at or changing
 * anyone else's attendance still needs the attendance rights (`can`).
 */
export function hasSelfAttendance(access: Access | null | undefined): boolean {
  return Boolean(access?.modules.includes("attendance"));
}

export const MY_ATTENDANCE_HREF = "/attendance/me";

/**
 * Modules for the sidebar: `visibleModules`, plus Attendance pointing at My Attendance for people
 * who can't view the garage's attendance but can record their own.
 */
export function navModules(access: Access | null | undefined): ModuleDef[] {
  const visible: ModuleDef[] = visibleModules(access);
  if (!hasSelfAttendance(access) || visible.some((m) => m.key === "attendance")) return visible;
  return [...visible, { ...moduleDef("attendance"), href: MY_ATTENDANCE_HREF }];
}

/** First screen this person can open, or null when their role grants nothing usable. */
export function landingPath(access: Access | null | undefined): string | null {
  const key = LANDING_ORDER.find((m) => can(access, m, "view"));
  if (key) return moduleDef(key).href;
  // A role with no screens of its own still has My Attendance when the garage uses attendance.
  return hasSelfAttendance(access) ? MY_ATTENDANCE_HREF : null;
}

/**
 * What a staff member can do: their role's rights, nothing more. Roles are set up in
 * Settings → Roles. (Per-person changes saved before roles took this over stay in
 * staff.permission_overrides but are no longer read.)
 */
export function staffPermissions(rolePermissions: unknown): Permissions {
  return sanitizePermissions(rolePermissions);
}
