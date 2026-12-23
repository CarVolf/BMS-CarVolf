"use server";

import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "../../server/db";
import { updateGarageTags } from "../../server/cache-tags";
import { role, staff } from "@bms-carvolf/database/schema";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { sanitizePermissions } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { moduleDef } from "@bms-carvolf/config/modules";
import { roleTemplate } from "@bms-carvolf/config/role-templates";
import { ADMIN_ROLE_KEY, copiedRights, normalizePermissions, removedRights, roleEditRefusal, roleKeyFrom } from "./rules";
import { roleCreateSchema, rolePermissionsSchema, type RoleCreateInput, type RolePermissionsInput } from "./schemas";
import { isUuid, GONE_RESULT } from "../../lib/validation";

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

async function takenKeys(garageId: string) {
  return (await db.select({ key: role.key }).from(role).where(eq(role.garageId, garageId))).map((r) => r.key);
}

async function loadRole(garageId: string, id: string) {
  const [row] = await db.select().from(role).where(and(eq(role.id, id), eq(role.garageId, garageId)));
  return row ? { ...row, permissions: sanitizePermissions(row.permissions) } : null;
}

export async function createRole(input: RoleCreateInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertCan("staff", "settings");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = roleCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;
  const source = v.fromRoleId ? await loadRole(g, v.fromRoleId) : null;
  if (v.fromRoleId && !source) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { fromRoleId: ["That role no longer exists."] } };
  const rights = source ? copiedRights(source.permissions) : {};
  const copyRefusal = source ? roleEditRefusal({ roleKey: ctx.staff?.roleKey, permissions: ctx.access.permissions }, "", rights) : null;
  if (copyRefusal) return { ok: false, message: copyRefusal };

  const key = roleKeyFrom(v.name, await takenKeys(g));
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(role)
      .values({ garageId: g, key, name: v.name, description: v.description ?? null, isSystem: false, permissions: rights })
      .returning({ id: role.id });
    await logActivity(tx, ctx, {
      action: "create",
      entityType: "role",
      entityId: row!.id,
      summary: source ? `Created role ${v.name} from ${source.name}` : `Created role ${v.name}`,
    });
    return row!.id;
  });
  updateGarageTags(g, "roles");
  return { ok: true, data: { id }, message: `${v.name} created.` };
}

export async function duplicateRole(id: string): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertCan("staff", "settings");
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const source = await loadRole(g, id);
  if (!source) return { ok: false, message: "This role no longer exists." };
  const rights = copiedRights(source.permissions);
  const copyRefusal = roleEditRefusal({ roleKey: ctx.staff?.roleKey, permissions: ctx.access.permissions }, "", rights);
  if (copyRefusal) return { ok: false, message: copyRefusal };
  const name = `${source.name} (Copy)`.slice(0, 60);
  const key = roleKeyFrom(name, await takenKeys(g));
  const newId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(role)
      .values({ garageId: g, key, name, description: source.description, isSystem: false, permissions: rights })
      .returning({ id: role.id });
    await logActivity(tx, ctx, { action: "create", entityType: "role", entityId: row!.id, summary: `Duplicated role ${source.name} as ${name}` });
    return row!.id;
  });
  updateGarageTags(g, "roles");
  return { ok: true, data: { id: newId }, message: `${name} created.` };
}

export async function saveRole(id: string, input: RolePermissionsInput): Promise<ActionResult> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("staff", "settings");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = rolePermissionsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;
  const current = await loadRole(g, id);
  if (!current) return { ok: false, message: "This role no longer exists." };

  const next = sanitizePermissions(normalizePermissions(v.permissions));
  const refusal = roleEditRefusal({ roleKey: ctx.staff?.roleKey, permissions: ctx.access.permissions }, current.key, next);
  if (refusal) return { ok: false, message: refusal };
  if (current.key === ADMIN_ROLE_KEY) {
    const removed = removedRights(current.permissions, next);
    if (removed.length) {
      return { ok: false, message: `Garage Admin must keep every right, including ${moduleDef(removed[0]!.module).label} (${removed[0]!.right}).` };
    }
  }
  const meta = current.isSystem ? {} : { name: v.name ?? current.name, description: v.description ?? null };

  await db.transaction(async (tx) => {
    await tx.update(role).set({ permissions: next, ...meta }).where(and(eq(role.id, id), eq(role.garageId, g)));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "role",
      entityId: id,
      summary: `Updated permissions for ${meta.name ?? current.name}`,
      before: { permissions: current.permissions, name: current.name, description: current.description },
      after: { permissions: next, ...meta },
    });
  });
  updateGarageTags(g, "roles");
  return { ok: true, data: undefined, message: "Role saved. People with this role get the change on their next page load." };
}

export async function resetRoleToTemplate(id: string): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("staff", "settings");
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const current = await loadRole(g, id);
  if (!current) return { ok: false, message: "This role no longer exists." };
  const template = current.isSystem ? roleTemplate(current.key) : undefined;
  if (!template) return { ok: false, message: "Only system roles have a template to reset to." };
  const next = sanitizePermissions(template.permissions);
  const refusal = roleEditRefusal({ roleKey: ctx.staff?.roleKey, permissions: ctx.access.permissions }, current.key, next);
  if (refusal) return { ok: false, message: refusal };
  if (current.key === ADMIN_ROLE_KEY && removedRights(current.permissions, next).length) {
    return { ok: false, message: "Garage Admin must keep every right." };
  }
  await db.transaction(async (tx) => {
    await tx.update(role).set({ permissions: next }).where(and(eq(role.id, id), eq(role.garageId, g)));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "role",
      entityId: id,
      summary: `Reset ${current.name} to the default template`,
      before: { permissions: current.permissions },
      after: { permissions: next },
    });
  });
  updateGarageTags(g, "roles");
  return { ok: true, data: undefined, message: `${current.name} reset to its template.` };
}

export async function deleteRole(id: string): Promise<ActionResult> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("staff", "settings");
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const current = await loadRole(g, id);
  if (!current) return { ok: false, message: "This role no longer exists." };
  // Default (system) roles: only a Garage Admin may delete them, and never Garage Admin itself.
  // A deleted default can't be added back.
  if (current.key === ADMIN_ROLE_KEY) return { ok: false, message: "Garage Admin can't be deleted. Every garage keeps it." };
  if (current.isSystem && ctx.staff?.roleKey !== ADMIN_ROLE_KEY) return { ok: false, message: "Only a Garage Admin can delete a default role." };

  const outcome = await db.transaction(async (tx) => {
    const [{ n }] = await tx
      .select({ n: count() })
      .from(staff)
      .where(and(eq(staff.garageId, g), eq(staff.roleId, id), isNull(staff.deletedAt)));
    if (n > 0) return `${n} staff ${n === 1 ? "member has" : "members have"} this role. Move them to another role first.`;
    await tx.delete(role).where(and(eq(role.id, id), eq(role.garageId, g)));
    await logActivity(tx, ctx, { action: "delete", entityType: "role", entityId: id, summary: `Deleted role ${current.name}`, before: { permissions: current.permissions } });
    return null;
  });
  if (outcome) return { ok: false, message: outcome };
  updateGarageTags(g, "roles");
  return { ok: true, data: undefined, message: `${current.name} deleted.` };
}
