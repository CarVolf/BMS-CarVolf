import { MODULE_KEYS, RIGHTS, type ModuleKey, type Right } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import { LINE_ROLE_TEMPLATES, ROLE_TEMPLATES, type Permissions } from "@bms-carvolf/config/role-templates";

/**
 * Pure staff and role rules, shared by server actions and unit tests. No database access.
 */

export const ADMIN_ROLE_KEY = "garage_admin";

export type AdminCandidate = {
  id: string;
  roleKey: string | null;
  status: "active" | "invited" | "disabled";
  /** Has a usable login (linked user with a password). */
  hasLogin: boolean;
  archived?: boolean;
};

/** Counts toward "at least one Garage Admin must remain": active, not archived, can sign in, admin role. */
export function isWorkingAdmin(s: AdminCandidate): boolean {
  return s.roleKey === ADMIN_ROLE_KEY && s.status === "active" && s.hasLogin && !s.archived;
}

/**
 * True when applying `change` to staff `id` would leave the garage with no working Garage Admin.
 * Garages that already have none (bad data) are not blocked from fixing other records,
 * only from making it worse for the record that was an admin.
 */
export function breaksLastAdmin(members: readonly AdminCandidate[], id: string, change: Partial<Omit<AdminCandidate, "id">>): boolean {
  const target = members.find((m) => m.id === id);
  if (!target || !isWorkingAdmin(target)) return false;
  const after = members.map((m) => (m.id === id ? { ...m, ...change } : m));
  return !after.some(isWorkingAdmin);
}

/** Any right other than view implies view; unknown modules and rights are dropped. Stable order. */
export function normalizePermissions(raw: Partial<Record<string, readonly string[]>>): Permissions {
  const out: Permissions = {};
  for (const key of MODULE_KEYS) {
    const given = raw[key];
    if (!given?.length) continue;
    const set = new Set(given.filter((r): r is Right => (RIGHTS as readonly string[]).includes(r)));
    if (set.size === 0) continue;
    set.add("view");
    out[key] = RIGHTS.filter((r) => set.has(r));
  }
  return out;
}

/**
 * What a copy of a role takes along: the rights the role editor shows. Garage Admin already holds rights
 * on modules of product lines that aren't open yet; a copy must neither carry them unseen nor be
 * refused because of them.
 */
export function copiedRights(source: Permissions): Permissions {
  return Object.fromEntries(Object.entries(source).filter(([key]) => moduleReleased(key as ModuleKey)));
}

/** Rights present in `current` but missing from `next`. */
export function removedRights(current: Permissions, next: Permissions): { module: ModuleKey; right: Right }[] {
  const out: { module: ModuleKey; right: Right }[] = [];
  for (const key of MODULE_KEYS) {
    for (const right of current[key] ?? []) {
      if (!next[key]?.includes(right)) out.push({ module: key, right });
    }
  }
  return out;
}

/** Every right in `inner` is also in `outer`. */
export function isWithin(inner: Permissions, outer: Permissions): boolean {
  return removedRights(inner, outer).length === 0;
}

/**
 * Who may assign or manage a staff member holding `rolePermissions`: a Garage Admin always;
 * anyone else only when that role grants nothing the actor doesn't have. The staff settings right
 * alone (a custom role can carry it) is not enough: it would let its holder give someone, or a
 * second account of their own, rights they lack (docs/security/rbac-permission-matrix.md §2).
 */
export function canManageRole(actor: { permissions: Permissions; isGarageAdmin: boolean }, rolePermissions: Permissions): boolean {
  return actor.isGarageAdmin || isWithin(rolePermissions, actor.permissions);
}

export const ADMIN_ONLY = "Only a Garage Admin can give the Garage Admin role or change a Garage Admin.";

/**
 * The Garage Admin role is reserved to Garage Admins: only they can give it, take it away, or
 * edit, deactivate, delete or reset the login of someone who holds it. Without this, anyone with
 * the staff settings right (possible through a custom role) could promote themselves or take
 * over an admin's account. Returns the refusal message, or null when allowed.
 */
export function adminChangeRefusal(actorRoleKey: string | null | undefined, targetRoleKey: string | null | undefined, nextRoleKey?: string | null): string | null {
  if (actorRoleKey === ADMIN_ROLE_KEY) return null;
  return targetRoleKey === ADMIN_ROLE_KEY || nextRoleKey === ADMIN_ROLE_KEY ? ADMIN_ONLY : null;
}

/**
 * Editing a role's rights: a Garage Admin may edit any role. Anyone else with the staff settings
 * right may not edit the role they hold themselves, and may not grant rights they don't have.
 */
export function roleEditRefusal(
  actor: { roleKey: string | null | undefined; permissions: Permissions },
  roleKey: string,
  next: Permissions,
): string | null {
  if (actor.roleKey === ADMIN_ROLE_KEY) return null;
  if (roleKey === ADMIN_ROLE_KEY) return ADMIN_ONLY;
  if (roleKey === actor.roleKey) return "You can't change the rights of your own role. Ask a Garage Admin.";
  if (!isWithin(next, actor.permissions)) return "You can't give a role rights you don't have yourself.";
  return null;
}

/** Highest numeric suffix among EMP-0001 or CVG001_0001 style codes, 0 when none. */
export function maxEmployeeNumber(codes: readonly string[]): number {
  let max = 0;
  for (const code of codes) {
    const m = /^(?:EMP-|[A-Z0-9-]+_)(\d+)$/.exec(code);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** "Senior Technician (Night)" → "senior_technician_night"; never one of the reserved keys. */
export function roleKeyFrom(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "role";
  const used = new Set([...taken, ...[...ROLE_TEMPLATES, ...LINE_ROLE_TEMPLATES].map((t) => t.key)]);
  let key = base;
  for (let i = 2; used.has(key); i++) key = `${base}_${i}`;
  return key;
}

/** Plan staff limit: null (unlimited) never blocks. */
export function atStaffLimit(activeCount: number, maxStaff: number | null | undefined): boolean {
  return maxStaff != null && activeCount >= maxStaff;
}
