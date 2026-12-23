import "server-only";
import { byRoleOrder } from "@bms-carvolf/config/role-templates";
import { notGarageAdmin } from "./plan-count";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../server/db";
import { cachedRoles } from "../../server/reference-cache";
import { account, activityLog, branch, garageSubscription, plan, role, staff, staffBranch } from "@bms-carvolf/database/schema";
import { inGarage, liveInGarage } from "@bms-carvolf/database/scope";
import type { DbOrTx } from "../../server/db/types";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { sanitizePermissions } from "@bms-carvolf/authorization/access";
import { offsetOf, type ListParams } from "../../lib/list-params";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import type { Permissions } from "@bms-carvolf/config/role-templates";
import type { AdminCandidate } from "./rules";
import type { LoginState } from "./schemas";
import { RECENT_ACTIVITY_LIMIT } from "../../lib/activity";

export const STAFF_SORT = ["name", "code", "role", "status"] as const;

/** Linked user with a password = can sign in; linked without one = invite pending. */
const hasPassword = sql<boolean>`exists (select 1 from ${account} where ${account.userId} = ${staff.userId} and ${account.providerId} = 'credential' and ${account.password} is not null)`;
const loginState = sql<LoginState>`case when ${staff.userId} is null then 'none' when ${hasPassword} then 'active' else 'pending' end`;

export type StaffRow = {
  id: string;
  name: string;
  employeeCode: string;
  designation: string | null;
  department: string | null;
  roleName: string | null;
  phone: string | null;
  branches: string | null;
  login: LoginState;
  isDriver: boolean;
  status: "active" | "invited" | "disabled";
};

export type StaffListFilters = { roleId?: string; status?: string; login?: string };

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Reference pattern for module queries:
 *  1. authorise inside the query (never trust the caller to have checked),
 *  2. scope by the caller's garage,
 *  3. select only the columns the UI needs, paginate on the server.
 */
export async function listStaff(params: ListParams, filters: StaffListFilters = {}, scope?: GarageContext): Promise<{ rows: StaffRow[]; total: number }> {
  const ctx = scope ?? (await requireModule("staff"));
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const search = q
    ? or(
        ilike(staff.name, `%${q}%`),
        ilike(staff.employeeCode, `%${q}%`),
        ilike(staff.phone, `%${q.replace(/\D/g, "") || q}%`),
        ilike(staff.email, `%${q}%`),
      )
    : undefined;
  const roleFilter = filters.roleId && UUID.test(filters.roleId) ? eq(staff.roleId, filters.roleId) : undefined;
  const statusFilter = filters.status === "active" || filters.status === "disabled" ? eq(staff.status, filters.status) : undefined;
  const loginFilter =
    filters.login === "active" || filters.login === "pending" || filters.login === "none" ? sql`${loginState} = ${filters.login}` : undefined;
  const where = liveInGarage(staff, g, search as SQL | undefined, roleFilter, statusFilter, loginFilter);

  const branchesSq = db
    .select({
      staffId: staffBranch.staffId,
      names: sql<string>`string_agg(${branch.name}, ', ' order by ${staffBranch.isHome} desc, ${branch.name})`.as("names"),
    })
    .from(staffBranch)
    .innerJoin(branch, eq(staffBranch.branchId, branch.id))
    .where(and(eq(branch.garageId, g), isNull(branch.deletedAt)))
    .groupBy(staffBranch.staffId)
    .as("b");

  const sortCol = { name: staff.name, code: staff.employeeCode, role: role.name, status: staff.status }[params.sort?.field ?? "name"] ?? staff.name;
  const order = params.sort?.dir === "desc" ? desc(sortCol) : asc(sortCol);

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: staff.id,
        name: staff.name,
        employeeCode: staff.employeeCode,
        designation: staff.designation,
        department: staff.department,
        roleName: role.name,
        phone: staff.phone,
        branches: branchesSq.names,
        login: loginState,
        isDriver: staff.isDriver,
        status: staff.status,
      })
      .from(staff)
      .leftJoin(role, eq(staff.roleId, role.id))
      .leftJoin(branchesSq, eq(branchesSq.staffId, staff.id))
      .where(where)
      .orderBy(order, asc(staff.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ total: count() }).from(staff).where(where),
  ]);

  return { rows, total };
}

/** Active, non-archived staff (Garage Admins excluded) against the live plan's limit. Internal: callers authorise. */
export async function staffHeadcount(garageId: string, conn: DbOrTx = db) {
  const [[{ active }], [sub]] = await Promise.all([
    conn.select({ active: count() }).from(staff).where(liveInGarage(staff, garageId, and(eq(staff.status, "active"), notGarageAdmin))),
    conn
      .select({ planName: plan.name, maxStaff: plan.maxStaff })
      .from(garageSubscription)
      .innerJoin(plan, eq(garageSubscription.planId, plan.id))
      .where(and(eq(garageSubscription.garageId, garageId), inArray(garageSubscription.status, ["trialing", "active", "past_due"]))),
  ]);
  return { active, maxStaff: sub?.maxStaff ?? null, planName: sub?.planName ?? null };
}

export async function getStaffHeadcount() {
  const ctx = await requireModule("staff");
  return staffHeadcount(ctx.garage.id);
}

/** Roles, branches and possible managers for the add/edit sheet. */
export async function staffFormOptions() {
  const ctx = await requireModule("staff");
  const g = ctx.garage.id;
  const [roles, branches, managers] = await Promise.all([
    cachedRoles(g),
    db
      .select({ id: branch.id, name: branch.name, code: branch.code, isPrimary: branch.isPrimary })
      .from(branch)
      .where(liveInGarage(branch, g, eq(branch.status, "active")))
      .orderBy(desc(branch.isPrimary), asc(branch.name)),
    db
      .select({ id: staff.id, name: staff.name, employeeCode: staff.employeeCode })
      .from(staff)
      .where(liveInGarage(staff, g, eq(staff.status, "active")))
      .orderBy(asc(staff.name)),
  ]);
  return {
    roles: roles.map((r) => ({ id: r.id, key: r.key, name: r.name, isSystem: r.isSystem, permissions: sanitizePermissions(r.permissions) })),
    branches,
    managers,
  };
}
export type StaffFormOptions = Awaited<ReturnType<typeof staffFormOptions>>;

export async function getStaff(id: string) {
  const ctx = await requireModule("staff");
  const g = ctx.garage.id;
  if (!UUID.test(id)) return null;
  const [row] = await db
    .select({ staff, roleName: role.name, roleKey: role.key, rolePermissions: role.permissions, login: loginState })
    .from(staff)
    .leftJoin(role, eq(staff.roleId, role.id))
    .where(liveInGarage(staff, g, eq(staff.id, id)));
  if (!row) return null;

  const [branches, [manager], activity] = await Promise.all([
    db
      .select({ id: branch.id, name: branch.name, isHome: staffBranch.isHome })
      .from(staffBranch)
      .innerJoin(branch, eq(staffBranch.branchId, branch.id))
      .where(and(eq(staffBranch.staffId, id), eq(branch.garageId, g), isNull(branch.deletedAt)))
      .orderBy(desc(staffBranch.isHome), asc(branch.name)),
    row.staff.reportingToId
      ? db
          .select({ id: staff.id, name: staff.name, employeeCode: staff.employeeCode })
          .from(staff)
          .where(inGarage(staff, g, eq(staff.id, row.staff.reportingToId)))
      : Promise.resolve([]),
    db
      .select({ id: activityLog.id, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "staff"), eq(activityLog.entityId, id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(RECENT_ACTIVITY_LIMIT),
  ]);

  return { ...row, rolePermissions: sanitizePermissions(row.rolePermissions), branches, manager: manager ?? null, activity };
}

/** Staff fields the Garage Admin guard needs, for every live staff member. Internal: callers authorise. */
export async function adminCandidates(conn: DbOrTx, garageId: string): Promise<AdminCandidate[]> {
  const rows = await conn
    .select({ id: staff.id, roleKey: role.key, status: staff.status, hasLogin: sql<boolean>`(${staff.userId} is not null and ${hasPassword})` })
    .from(staff)
    .leftJoin(role, eq(staff.roleId, role.id))
    .where(liveInGarage(staff, garageId));
  return rows.map((r) => ({ ...r, hasLogin: Boolean(r.hasLogin) }));
}

// ---------- Roles ----------

export type RoleRow = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  staffCount: number;
  moduleCount: number;
};

export async function listRoles(): Promise<RoleRow[]> {
  const ctx = await requireModule("staff", "settings");
  const g = ctx.garage.id;
  const counts = db
    .select({ roleId: staff.roleId, n: count().as("n") })
    .from(staff)
    .where(liveInGarage(staff, g))
    .groupBy(staff.roleId)
    .as("c");
  const rows = await db
    .select({
      id: role.id,
      key: role.key,
      name: role.name,
      description: role.description,
      isSystem: role.isSystem,
      permissions: role.permissions,
      staffCount: sql<number>`coalesce(${counts.n}, 0)::int`,
    })
    .from(role)
    .leftJoin(counts, eq(counts.roleId, role.id))
    .where(inGarage(role, g))
    .orderBy(desc(role.isSystem), asc(role.name));
  return rows.sort(byRoleOrder).map(({ permissions, ...r }) => ({ ...r, moduleCount: Object.keys(sanitizePermissions(permissions)).filter((k) => moduleReleased(k as ModuleKey)).length }));
}

export async function getRole(id: string) {
  const ctx = await requireModule("staff", "settings");
  const g = ctx.garage.id;
  if (!UUID.test(id)) return null;
  const [row] = await db.select().from(role).where(inGarage(role, g, eq(role.id, id)));
  if (!row) return null;
  const assigned = await db
    .select({ id: staff.id, name: staff.name, employeeCode: staff.employeeCode, designation: staff.designation, status: staff.status, login: loginState })
    .from(staff)
    .where(liveInGarage(staff, g, eq(staff.roleId, id)))
    .orderBy(asc(staff.name));
  return { role: { ...row, permissions: sanitizePermissions(row.permissions) as Permissions }, assigned };
}
