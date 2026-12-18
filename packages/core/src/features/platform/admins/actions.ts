"use server";

import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../../server/db";
import { platformAdmin, platformRole, staff, supportGrant, twoFactor, user, verification } from "@bms-carvolf/database/schema";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { adminDepartments } from "../console-settings/store";
import { emailInvite, linkNote } from "../../../server/email/accounts";
import type { Tx } from "../../../server/db/types";
import { auth } from "../../../server/auth/auth";
import { assertPlatform, ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { revokeAppSessions } from "../../../server/auth/revoke";
import { recordSecurityEvent } from "../../../server/auth/security-events";
import { logPlatformActivity } from "../../../server/platform-audit";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { surfaceAuthUrl } from "../../../env";
import { hashInviteToken, INVITE_TTL_MS, inviteIdentifier, newInviteToken, setPasswordUrl } from "../../staff/invite-token";
import { adminChangeBlocked } from "./rules";
import { ADMIN_ROLE_LABELS, inviteAdminSchema, SAME_AS_SIGN_IN, updateAdminAccessSchema, updateAdminSchema, type AdminRole, type AdminStatus, type InviteAdminInput, type InviteLink, type UpdateAdminAccessInput, type UpdateAdminInput } from "./schemas";
import { limitByUser, RATE_LIMITS, tooManyMessage } from "../../../server/rate-limit";

/*
 * Console admins. Only Super Admins manage them (assertPlatform(..., { superAdmin: true })).
 *
 * Invites: there is no email provider, so the Super Admin gets a one-time set-password link
 * (72 hours) to share. Only its SHA-256 is stored, in Better Auth's verification table, under
 * the same identifier the public /set-password page consumes. The row stays `invited` until
 * the person sets their password (see activation.ts). Someone who already has a CarVolf
 * Garage password (e.g. garage staff) is never sent a reset link: their access is active
 * straight away and they sign in as they already do. No default passwords exist.
 */

const UUID = /^[0-9a-f-]{36}$/i;
/** "Super Admin", or the Admin's console role name ("Support"), for the invite email. */
async function consoleRoleName(role: string, platformRoleId: string | null): Promise<string> {
  if (role === "super_admin") return "Super Admin";
  if (!platformRoleId) return "Admin";
  const [r] = await db.select({ name: platformRole.name }).from(platformRole).where(eq(platformRole.id, platformRoleId));
  return r?.name ?? "Admin";
}

function refused(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

async function writeInviteToken(tx: Tx, userId: string): Promise<string> {
  const token = newInviteToken();
  await tx.delete(verification).where(eq(verification.identifier, inviteIdentifier(userId)));
  await tx.insert(verification).values({
    id: randomUUID(),
    identifier: inviteIdentifier(userId),
    value: hashInviteToken(token),
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  });
  return token;
}

async function credentialState(userId: string) {
  const c = await auth.$context;
  const accounts = await c.internalAdapter.findAccounts(userId);
  return accounts.some((a) => a.providerId === "credential" && !!a.password);
}

/** Active Super Admins, locked so two concurrent demotions can't both pass the last-one check. */
async function lockedSuperAdminCount(tx: Tx): Promise<number> {
  const rows = await tx
    .select({ id: platformAdmin.id })
    .from(platformAdmin)
    .where(and(eq(platformAdmin.role, "super_admin"), eq(platformAdmin.status, "active")))
    .for("update");
  return rows.length;
}

export async function inviteAdmin(input: InviteAdminInput): Promise<ActionResult<InviteLink>> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  const limited = await limitByUser("invite", ctx.user.id, RATE_LIMITS.inviteUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "invite links") };
  const parsed = inviteAdminSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;

  const c = await auth.$context;
  const found = await c.internalAdapter.findUserByEmail(v.email, { includeAccounts: true });
  let userId: string;
  let hasPassword = false;
  if (found) {
    userId = found.user.id;
    hasPassword = found.accounts.some((a) => a.providerId === "credential" && !!a.password);
  } else {
    const created = await c.internalAdapter.createUser({ email: v.email, name: v.name, emailVerified: false }, { method: "admin" });
    userId = created.id;
  }

  const outcome = await db.transaction(async (tx) => {
    const resolved = await withRoleAreas(tx, v);
    if (typeof resolved === "string") return resolved;
    Object.assign(v, resolved);
    const [existing] = await tx.select({ status: platformAdmin.status }).from(platformAdmin).where(eq(platformAdmin.userId, userId)).for("update");
    if (existing) {
      return existing.status === "disabled"
        ? `${v.email} already has a console account that is disabled. Enable it from the list instead.`
        : `${v.email} already has console access.`;
    }
    if (found) {
      // A garage-app set-up of two-step sign-in can't be checked by the console (each app has its own
      // key), so it's cleared: the console then has them set it up at their first console sign-in.
      const cleared = await tx.delete(twoFactor).where(eq(twoFactor.userId, userId)).returning({ id: twoFactor.id });
      if (cleared.length) await tx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, userId));
    }
    // Contact details: a new login takes them; an existing login keeps what its owner set and only fills gaps.
    if (v.phone) await tx.update(user).set({ phone: v.phone }).where(found ? and(eq(user.id, userId), isNull(user.phone)) : eq(user.id, userId));
    if (v.recoveryEmail) await tx.update(user).set({ recoveryEmail: v.recoveryEmail }).where(found ? and(eq(user.id, userId), isNull(user.recoveryEmail)) : eq(user.id, userId));
    const status: AdminStatus = hasPassword ? "active" : "invited";
    const [row] = await tx
      .insert(platformAdmin)
      .values({ userId, role: v.role, areas: v.areas, platformRoleId: v.platformRoleId, status, invitedBy: ctx.user.id })
      .returning({ id: platformAdmin.id });
    const token = hasPassword ? null : await writeInviteToken(tx, userId);
    await logPlatformActivity(tx, ctx, null, {
      action: "create",
      entityType: "platform_admin",
      entityId: row!.id,
      summary: `Invited ${v.email} as ${ADMIN_ROLE_LABELS[v.role]}`,
      after: { email: v.email, role: v.role, areas: v.areas, status },
    });
    return { token };
  });
  if (typeof outcome === "string") return { ok: false, message: outcome, fieldErrors: { email: [outcome] } };
  if (!outcome.token) {
    return { ok: true, data: { url: null, message: `${v.name} already has a CarVolf Garage login, so their console access is active. They sign in with their existing password.` } };
  }
  const url = setPasswordUrl(surfaceAuthUrl(), outcome.token, userId);
  const emailed = await emailInvite({ to: v.email, name: v.name, garageName: null, roleName: await consoleRoleName(v.role, v.platformRoleId), url });
  return { ok: true, data: { url, message: linkNote(emailed ? v.email : null) } };
}

/** An Admin with a console role opens exactly that role's areas. */
async function withRoleAreas<T extends { role: string; areas: PlatformArea[]; platformRoleId: string | null }>(tx: Tx, v: T): Promise<T | string> {
  if (v.role !== "admin" || !v.platformRoleId) return { ...v, platformRoleId: null };
  const [r] = await tx.select({ areas: platformRole.areas }).from(platformRole).where(eq(platformRole.id, v.platformRoleId));
  if (!r) return "That console role no longer exists. Choose another.";
  return { ...v, areas: [...r.areas].sort() as PlatformArea[] };
}

export async function updateAdmin(id: string, input: UpdateAdminInput): Promise<ActionResult> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!UUID.test(id)) return { ok: false, message: "This admin no longer exists." };
  const parsed = updateAdminSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { role, areas, platformRoleId, ...v } = parsed.data;
  return writeAdmin(ctx, id, { role, areas, platformRoleId }, {
    name: v.name,
    phone: v.phone ?? null,
    recoveryEmail: v.recoveryEmail ?? null,
    dateOfBirth: v.dateOfBirth ?? null,
    gender: v.gender ?? null,
    department: v.department ?? null,
    bio: v.bio ?? null,
  });
}

/**
 * Change only an admin's role and areas (the Console app). Their name and personal details stay as they are, read in
 * the same transaction, so the phone never handles them. The same rules as updateAdmin apply.
 */
export async function updateAdminAccess(id: string, input: UpdateAdminAccessInput): Promise<ActionResult> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!UUID.test(id)) return { ok: false, message: "This admin no longer exists." };
  const parsed = updateAdminAccessSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return writeAdmin(ctx, id, parsed.data, null);
}

type AdminAccess = { role: AdminRole; areas: PlatformArea[]; platformRoleId: string | null };
type AdminDetails = {
  /** undefined: the name stays as it is. */
  name: string | undefined;
  phone: string | null;
  recoveryEmail: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  department: string | null;
  bio: string | null;
};

/** The write behind updateAdmin and updateAdminAccess. [details] null keeps the name and personal details as they are. */
async function writeAdmin(ctx: PlatformContext, id: string, access: AdminAccess, details: AdminDetails | null): Promise<ActionResult> {
  const v = { ...access };
  const outcome = await db.transaction(async (tx) => {
    const resolved = await withRoleAreas(tx, v);
    if (typeof resolved === "string") return resolved;
    Object.assign(v, resolved);
    const supers = await lockedSuperAdminCount(tx);
    const [target] = await tx.select().from(platformAdmin).where(eq(platformAdmin.id, id)).for("update");
    if (!target) return "This admin no longer exists.";
    const [login] = await tx
      .select({ name: user.name, email: user.email, phone: user.phone, recoveryEmail: user.recoveryEmail, dateOfBirth: user.dateOfBirth, gender: user.gender, department: user.department, bio: user.bio })
      .from(user)
      .where(eq(user.id, target.userId));
    if (!login) return "This admin no longer exists.";
    if (details?.recoveryEmail && details.recoveryEmail === login.email) return { field: "recoveryEmail", message: SAME_AS_SIGN_IN };

    const sameAreas = JSON.stringify([...target.areas].sort()) === JSON.stringify(v.areas);
    const accessChanged = target.role !== v.role || !sameAreas || (target.platformRoleId ?? null) !== v.platformRoleId;
    const next = details ? { ...details, name: details.name ?? login.name } : null;
    const changedKeys = next ? (Object.keys(next) as (keyof typeof next)[]).filter((k) => (next[k] ?? null) !== (login[k] ?? null)) : [];
    // Departments come from Console Settings → Departments (a department no longer listed can stay).
    if (next?.department && next.department !== login.department && !(await adminDepartments(tx)).includes(next.department)) {
      return { field: "department", message: "Choose a department from the list." };
    }
    if (accessChanged) {
      const blocked = adminChangeBlocked(ctx.user.id, target, { role: v.role }, supers);
      if (blocked) return blocked;
      await tx.update(platformAdmin).set({ role: v.role, areas: v.areas, platformRoleId: v.platformRoleId }).where(eq(platformAdmin.id, id));
      await logPlatformActivity(tx, ctx, null, {
        action: "update",
        entityType: "platform_admin",
        entityId: id,
        summary: `Changed console access to ${ADMIN_ROLE_LABELS[v.role]}${v.role === "admin" ? ` (${v.areas.length} areas)` : ""}`,
        before: { role: target.role, areas: target.areas },
        after: { role: v.role, areas: v.areas },
      });
    }
    if (next && changedKeys.length) {
      await tx.update(user).set({ ...next, updatedAt: new Date() }).where(eq(user.id, target.userId));
      // tenant-scope: the same person's staff records keep their name in step, as My Profile does
      if (changedKeys.includes("name")) await tx.update(staff).set({ name: next.name, updatedAt: new Date() }).where(and(eq(staff.userId, target.userId), isNull(staff.deletedAt)));
      await logPlatformActivity(tx, ctx, null, {
        action: "update",
        entityType: "platform_admin",
        entityId: id,
        summary: `Updated details for ${login.email}`,
        before: Object.fromEntries(changedKeys.map((k) => [k, login[k] ?? null])),
        after: Object.fromEntries(changedKeys.map((k) => [k, next[k]])),
      });
    }
    return null;
  });
  if (outcome && typeof outcome === "object") return { ok: false, message: "Check the highlighted fields.", fieldErrors: { [outcome.field]: [outcome.message] } };
  if (outcome) return { ok: false, message: outcome };
  return { ok: true, data: undefined, message: "Admin updated." };
}

/** Disable (console access ends on their next request; their login stays for any garage work) or enable again. */
export async function setAdminStatus(id: string, next: "active" | "disabled"): Promise<ActionResult> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!UUID.test(id) || (next !== "active" && next !== "disabled")) return { ok: false, message: "This admin no longer exists." };

  const [row] = await db.select({ userId: platformAdmin.userId }).from(platformAdmin).where(eq(platformAdmin.id, id));
  if (!row) return { ok: false, message: "This admin no longer exists." };
  // Enabling someone who never set a password puts them back to Invited; they need a fresh link.
  const enabledStatus: AdminStatus = next === "active" && !(await credentialState(row.userId)) ? "invited" : "active";

  const outcome = await db.transaction(async (tx) => {
    const supers = await lockedSuperAdminCount(tx);
    const [target] = await tx.select().from(platformAdmin).where(eq(platformAdmin.id, id)).for("update");
    if (!target) return "This admin no longer exists.";
    const status: AdminStatus = next === "disabled" ? "disabled" : enabledStatus;
    if (next === "active" && target.status !== "disabled") return null;
    if (next === "disabled" && target.status === "disabled") return null;
    const blocked = adminChangeBlocked(ctx.user.id, target, { status }, supers);
    if (blocked) return blocked;
    await tx.update(platformAdmin).set({ status }).where(eq(platformAdmin.id, id));
    // Disabled: signed out of the console at once; their garage session, if any, stays (G5).
    if (status === "disabled") await revokeAppSessions(tx, [target.userId], "console", { reason: "console_admin_disabled", actorId: ctx.user.id });
    // Any garage they had open in support mode closes too (G2).
    if (status === "disabled") {
      // tenant-scope: a disabled admin's open support grants, whichever garage they are for (platform-level, G2)
      const closed = await tx
        .update(supportGrant)
        .set({ endedAt: new Date(), endReason: "admin_disabled" })
        .where(and(eq(supportGrant.adminUserId, target.userId), isNull(supportGrant.endedAt)))
        .returning({ id: supportGrant.id, garageId: supportGrant.garageId });
      for (const c of closed) await recordSecurityEvent(tx, { event: "support_closed", userId: target.userId, actorId: ctx.user.id, detail: { grantId: c.id, garageId: c.garageId, reason: "admin_disabled" } });
    }
    // A pending console link stops working once access is disabled.
    if (status === "disabled" && target.status === "invited") await tx.delete(verification).where(eq(verification.identifier, inviteIdentifier(target.userId)));
    await logPlatformActivity(tx, ctx, null, {
      action: "status_change",
      entityType: "platform_admin",
      entityId: id,
      summary: status === "disabled" ? "Disabled console access" : "Enabled console access",
      before: { status: target.status },
      after: { status },
    });
    return null;
  });
  if (outcome) return { ok: false, message: outcome };
  return { ok: true, data: undefined, message: next === "disabled" ? "Access disabled." : enabledStatus === "invited" ? "Enabled. Resend the invite so they can set a password." : "Access enabled." };
}

/** New one-time link for an Invited admin (earlier links stop working). */
export async function resendAdminInvite(id: string): Promise<ActionResult<InviteLink>> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  const limited = await limitByUser("invite", ctx.user.id, RATE_LIMITS.inviteUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "invite links") };
  if (!UUID.test(id)) return { ok: false, message: "This admin no longer exists." };
  const [row] = await db.select({ userId: platformAdmin.userId, status: platformAdmin.status }).from(platformAdmin).where(eq(platformAdmin.id, id));
  if (!row) return { ok: false, message: "This admin no longer exists." };
  if (row.status !== "invited") return { ok: false, message: "Only invited admins get a new link." };
  const hasPassword = await credentialState(row.userId);

  const outcome = await db.transaction(async (tx) => {
    const [target] = await tx.select({ status: platformAdmin.status }).from(platformAdmin).where(eq(platformAdmin.id, id)).for("update");
    if (target?.status !== "invited") return "Only invited admins get a new link.";
    if (hasPassword) {
      // They set a password already (or had one): the invite is accepted.
      await tx.update(platformAdmin).set({ status: "active" }).where(eq(platformAdmin.id, id));
      await logPlatformActivity(tx, ctx, null, { action: "status_change", entityType: "platform_admin", entityId: id, summary: "Activated console access (password already set)", before: { status: "invited" }, after: { status: "active" } });
      return { token: null };
    }
    const token = await writeInviteToken(tx, row.userId);
    await logPlatformActivity(tx, ctx, null, { action: "update", entityType: "platform_admin", entityId: id, summary: "Sent a new console invite link" });
    return { token };
  });
  if (typeof outcome === "string") return { ok: false, message: outcome };
  if (!outcome.token) return { ok: true, data: { url: null, message: "They have already set a password, so their console access is now active." } };
  const url = setPasswordUrl(surfaceAuthUrl(), outcome.token, row.userId);
  const [who] = await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, row.userId));
  const [adm] = await db.select({ role: platformAdmin.role, platformRoleId: platformAdmin.platformRoleId }).from(platformAdmin).where(eq(platformAdmin.id, id));
  const emailed = who ? await emailInvite({ to: who.email, name: who.name, garageName: null, roleName: await consoleRoleName(adm?.role ?? "admin", adm?.platformRoleId ?? null), url }) : false;
  return { ok: true, data: { url, message: `${linkNote(emailed ? who!.email : null)} Earlier links no longer work.` } };
}

/**
 * Reset someone's two-step sign-in, e.g. after a lost phone with no backup codes left (G11). Clears
 * their authenticator and backup codes, signs them out of the console, and at their next sign-in
 * the password opens only the set-up page. Super Admins only, never on their own account (use a
 * backup code, or ask another Super Admin), and a reason is required.
 */
export async function resetAdminMfa(id: string, input: { reason: string }): Promise<ActionResult> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("admins", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (!UUID.test(id)) return { ok: false, message: "This admin no longer exists." };
  const reason = (input.reason ?? "").trim();
  if (reason.length < 5 || reason.length > 500) {
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: { reason: ["Say why, e.g. \"Lost phone, confirmed on a call\" (5 to 500 characters)."] } };
  }
  const [target] = await db
    .select({ userId: platformAdmin.userId, name: user.name, enabled: user.twoFactorEnabled })
    .from(platformAdmin)
    .innerJoin(user, eq(user.id, platformAdmin.userId))
    .where(eq(platformAdmin.id, id));
  if (!target) return { ok: false, message: "This admin no longer exists." };
  if (target.userId === ctx.user.id) return { ok: false, message: "You can't reset your own two-step sign-in. Sign in with a backup code, or ask another Super Admin." };
  if (!target.enabled) return { ok: false, message: `${target.name} hasn't set up two-step sign-in yet.` };

  await db.transaction(async (tx) => {
    await tx.delete(twoFactor).where(eq(twoFactor.userId, target.userId));
    await tx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, target.userId));
    // Signed out of the console at once; a garage session, if any, stays (the garage app has no two-step sign-in).
    await revokeAppSessions(tx, [target.userId], "console", { reason: "mfa_reset", actorId: ctx.user.id });
    await logPlatformActivity(tx, ctx, null, {
      action: "update",
      entityType: "platform_admin",
      entityId: id,
      summary: `Reset two-step sign-in for ${target.name}: ${reason}`,
      before: { twoFactorEnabled: true },
      after: { twoFactorEnabled: false, reason },
    });
    await recordSecurityEvent(tx, { event: "mfa_reset", userId: target.userId, actorId: ctx.user.id, detail: { reason } });
  });
  return { ok: true, data: undefined, message: `Two-step sign-in reset for ${target.name}. They set it up again at their next sign-in.` };
}
