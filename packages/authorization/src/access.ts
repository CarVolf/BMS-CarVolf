import { ALWAYS_ON, followsPlan, isModuleKey, LANDING_ORDER, SCREEN_MODULES, CURRENT_RELEASE, moduleDef, type ModuleDef, type ModuleKey, type Right } from "@bms-carvolf/config/modules";
import { DEFAULT_PRODUCTS, moduleInProducts } from "@bms-carvolf/config/products";
import type { Permissions } from "@bms-carvolf/config/role-templates";

/**
 * Pure access rules, shared by the server (guards) and the UI (navigation, buttons).
 * Effective access = role rights ∩ modules the garage has. Always re-checked on the server.
 */

export type ModuleOverride = { moduleKey: string; enabled: boolean };

/** Modules a garage has: plan modules (except screens on trial), then per-garage overrides (on or off), plus always-on. */
export function enabledModules(planModules: readonly string[], overrides: readonly ModuleOverride[] = [], products: readonly string[] = DEFAULT_PRODUCTS): ModuleKey[] {
  const set = new Set<ModuleKey>(planModules.filter(isModuleKey).filter(followsPlan));
  for (const o of overrides) {
    if (!isModuleKey(o.moduleKey)) continue;
    if (o.enabled) set.add(o.moduleKey);
    else set.delete(o.moduleKey);
  }
  for (const key of ALWAYS_ON) set.add(key);
  return [...set].filter((m) => moduleInProducts(m, products));
}

/**
 * Service steps a garage turns on for itself in Settings → Workflow. Off by default: a new
 * garage creates Job Cards directly and completes them without QC. A step can only be
 * switched on if the plan (with overrides) includes it.
 */
export const WORKFLOW_MODULES = ["check_in", "inspections", "qc"] as const satisfies readonly ModuleKey[];
export type WorkflowModule = (typeof WORKFLOW_MODULES)[number];
export type WorkflowSwitches = Record<WorkflowModule, boolean>;

/** Modules a garage uses: what it has (enabledModules) minus the workflow steps it left off. */
export function garageModules(planModules: readonly string[], overrides: readonly ModuleOverride[] = [], workflow?: Partial<WorkflowSwitches> | null, products: readonly string[] = DEFAULT_PRODUCTS): ModuleKey[] {
  return enabledModules(planModules, overrides, products).filter((m) => !(WORKFLOW_MODULES as readonly string[]).includes(m) || workflow?.[m as WorkflowModule] === true);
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
