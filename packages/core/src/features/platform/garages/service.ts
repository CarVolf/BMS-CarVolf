import "server-only";
import { countsTowardStaffLimit } from "../../staff/plan-count";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  account,
  branch,
  city,
  customer,
  garage,
  garageServiceCategoryExclusion,
  invoice,
  job,
  part,
  payment,
  platformAdmin,
  purchaseOrder,
  supplierBill,
  supplierCreditAllocation,
  supplierPayment,
  supplierReturn,
  stockTransfer,
  role,
  serviceCategory,
  session,
  staff,
  state,
  stockMovement,
  supplier,
  user,
  vehicle,
  vehicleOwnership,
  verification,
} from "@bms-carvolf/database/schema";
import type { Tx } from "../../../server/db/types";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { PlatformContext } from "../../../server/auth/session";
import { forgetTrustedDevices, garageLogins, revokeLostGarageAccess } from "../../../server/auth/revoke";
import { recordSecurityEvent } from "../../../server/auth/security-events";
import { garageStatusFor } from "../../subscription/rules";
import { liveSubscription } from "../../subscription/usage";
import { garageStatus } from "../../../config/status";
import { temporaryPassword } from "../../../lib/temporary-password";
import { inviteIdentifier } from "../../staff/invite-token";
import { ownerStaff } from "../provision";
import { adminCandidates, staffHeadcount } from "../../staff/queries";
import { atStaffLimit, breaksLastAdmin } from "../../staff/rules";
import { syncGarageServices } from "../masters/garage-sync";
import type { GarageBranchValues, GarageDetailsValues, GarageMemberValues } from "./schemas";

/*
 * Garage lifecycle changes made by the console, in the caller's transaction with the audit row.
 * requireGarage / assertGarage only let "trial" and "active" garages in, so inactive and
 * suspended garages are blocked everywhere in the garage app.
 */

export class GarageStatusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GarageStatusError";
  }
}

async function lock(tx: Tx, id: string) {
  const [row] = await tx
    .select({ id: garage.id, name: garage.name, code: garage.code, status: garage.status })
    .from(garage)
    .where(and(eq(garage.id, id), isNull(garage.deletedAt)))
    .for("update");
  if (!row) throw new GarageStatusError("This garage no longer exists.");
  return row;
}

/** Pending → trial or active, matching the live subscription. */
export async function approvePendingGarage(tx: Tx, ctx: PlatformContext, id: string): Promise<{ name: string; status: "trial" | "active" }> {
  const g = await lock(tx, id);
  if (g.status !== "pending") throw new GarageStatusError(`${g.name} isn't waiting for approval.`);
  const next = garageStatusFor(await liveSubscription(tx, id));
  await tx.update(garage).set({ status: next, approvedAt: new Date(), approvedBy: ctx.user.id }).where(eq(garage.id, id));
  await logPlatformActivity(tx, ctx, id, {
    action: "approve",
    entityType: "garage",
    entityId: id,
    summary: `Approved ${g.name} (${g.code})`,
    before: { status: g.status },
    after: { status: next },
  });
  return { name: g.name, status: next };
}

/** Activate (back to trial/active), deactivate or suspend. A reason is required to block a garage. */
export async function changeGarageStatus(
  tx: Tx,
  ctx: PlatformContext,
  id: string,
  status: "active" | "inactive" | "suspended",
  reason?: string,
): Promise<{ name: string; status: string }> {
  if (status !== "active" && !reason) throw new GarageStatusError("Enter a reason.");
  const g = await lock(tx, id);
  if (g.status === "pending") throw new GarageStatusError(`${g.name} is waiting for approval. Approve it first.`);
  const already = status === "active" ? g.status === "trial" || g.status === "active" : g.status === status;
  if (already) throw new GarageStatusError(`${g.name} is already ${garageStatus[g.status].label.toLowerCase()}.`);
  const next = status === "active" ? garageStatusFor(await liveSubscription(tx, id)) : status;
  await tx.update(garage).set({ status: next }).where(eq(garage.id, id));
  // Deactivated or suspended: its people are signed out of the garage app unless they work elsewhere (G5).
  if (next === "inactive" || next === "suspended") await revokeLostGarageAccess(tx, await garageLogins(tx, id), { reason: `garage_${next}`, actorId: ctx.user.id });
  await logPlatformActivity(tx, ctx, id, {
    action: "status_change",
    entityType: "garage",
    entityId: id,
    summary: `${status === "active" ? "Activated" : status === "inactive" ? "Deactivated" : "Suspended"} ${g.name}${reason ? `: ${reason}` : ""}`,
    before: { status: g.status },
    after: { status: next, reason: reason ?? null },
  });
  return { name: g.name, status: next };
}

// ---------- Edit Details ----------

/** A details change the form can show next to a field ("basic" field names, as in the form). */
export class GarageDetailsError extends Error {
  constructor(
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = "GarageDetailsError";
  }
}

/**
 * Profile and primary-branch address, changed directly by CarVolf (no approval request).
 * Pending change requests for the same fields are left alone: the approval screen already
 * flags a request as stale when the live value moved after it was filed.
 */
export async function updateGarageDetails(tx: Tx, ctx: PlatformContext, id: string, v: GarageDetailsValues): Promise<{ name: string }> {
  const [g] = await tx.select().from(garage).where(and(eq(garage.id, id), isNull(garage.deletedAt))).for("update");
  if (!g) throw new GarageStatusError("This garage no longer exists.");
  const [main] = await tx
    .select()
    .from(branch)
    .where(and(eq(branch.garageId, id), eq(branch.isPrimary, true), isNull(branch.deletedAt)))
    .for("update");

  const errors: Record<string, string[]> = {};
  const [st] = await tx.select({ id: state.id, name: state.name, gstCode: state.gstCode }).from(state).where(eq(state.id, v.stateId));
  if (!st) errors.stateId = ["Choose a state from the list."];
  if (v.cityId) {
    const [c] = await tx.select({ id: city.id }).from(city).where(and(eq(city.id, v.cityId), eq(city.stateId, v.stateId)));
    if (!c) errors.cityId = ["Choose a city in the selected state."];
  }
  if (st && v.gstin && v.gstin.slice(0, 2) !== st.gstCode) {
    errors.gstin = [`This GSTIN is registered in another state. GSTINs in ${st.name} start with ${st.gstCode}.`];
  }
  if (Object.keys(errors).length) throw new GarageDetailsError("Check the highlighted fields.", errors);

  const profile = {
    name: v.name,
    legalName: v.legalName ?? null,
    type: v.type,
    gstin: v.gstin ?? null,
    pan: v.pan ?? null,
    phone: v.phone,
    email: v.email ?? null,
    website: v.website ?? null,
  };
  const address = {
    addressLine1: v.addressLine1,
    addressLine2: v.addressLine2 ?? null,
    stateId: v.stateId,
    cityId: v.cityId ?? null,
    pincode: v.pincode ?? null,
  };
  const beforeProfile = Object.fromEntries(Object.keys(profile).map((k) => [k, g[k as keyof typeof profile] ?? null]));
  const beforeAddress = main ? Object.fromEntries(Object.keys(address).map((k) => [k, main[k as keyof typeof address] ?? null])) : null;
  const changed = (before: Record<string, unknown> | null, after: Record<string, unknown>) =>
    Object.keys(after).filter((k) => (before?.[k] ?? null) !== (after[k] ?? null));
  const profileChanges = changed(beforeProfile, profile);
  const addressChanges = main ? changed(beforeAddress, address) : [];
  if (!profileChanges.length && !addressChanges.length) throw new GarageDetailsError("Nothing changed.");

  if (profileChanges.length) await tx.update(garage).set({ ...profile, updatedAt: new Date() }).where(eq(garage.id, id));
  if (main) {
    // The primary branch carries the garage GSTIN unless the garage gave it its own.
    const branchGstin = main.gstin === g.gstin ? profile.gstin : main.gstin;
    if (addressChanges.length || branchGstin !== main.gstin) {
      await tx.update(branch).set({ ...address, gstin: branchGstin, updatedAt: new Date() }).where(and(eq(branch.id, main.id), eq(branch.garageId, id)));
    }
  }

  const pick = (o: Record<string, unknown> | null, keys: string[]) => (o ? Object.fromEntries(keys.map((k) => [k, o[k] ?? null])) : null);
  await logPlatformActivity(tx, ctx, id, {
    action: "update",
    entityType: "garage",
    entityId: id,
    summary: `Edited details of ${profile.name} (${g.code})`,
    before: { ...pick(beforeProfile, profileChanges), ...pick(beforeAddress, addressChanges) },
    after: { ...pick(profile, profileChanges), ...pick(address, addressChanges) },
  });
  return { name: profile.name };
}

// ---------- Archive, Restore, Erase ----------

/** The typed confirmation didn't match the garage code; the dialog shows it under that field. */
export class ConfirmCodeError extends GarageStatusError {}

function confirmMatches(typed: string, code: string, name: string) {
  if (typed !== code.toUpperCase()) throw new ConfirmCodeError(`That isn't ${name}'s garage code. Type ${code} to confirm.`);
}

/**
 * Archive: the garage leaves the console lists and nobody at it can sign in (the session
 * lookup skips archived garages). Data, plan and team stay exactly as they were, so
 * Restore brings it back unchanged.
 */
export async function archiveGarage(tx: Tx, ctx: PlatformContext, id: string, confirmCode: string, reason: string): Promise<{ name: string }> {
  const g = await lock(tx, id);
  confirmMatches(confirmCode, g.code, g.name);
  await tx.update(garage).set({ deletedAt: new Date() }).where(eq(garage.id, id));
  await revokeLostGarageAccess(tx, await garageLogins(tx, id), { reason: "garage_archived", actorId: ctx.user.id });
  await logPlatformActivity(tx, ctx, id, {
    action: "archive",
    entityType: "garage",
    entityId: id,
    summary: `Archived ${g.name} (${g.code}): ${reason}`,
    before: { archived: false },
    after: { archived: true, reason },
  });
  return { name: g.name };
}

async function lockArchived(tx: Tx, id: string) {
  const [row] = await tx
    .select({ id: garage.id, name: garage.name, code: garage.code })
    .from(garage)
    .where(and(eq(garage.id, id), isNotNull(garage.deletedAt)))
    .for("update");
  if (!row) throw new GarageStatusError("This garage isn't archived. Archive it first.");
  return row;
}

export async function restoreGarage(tx: Tx, ctx: PlatformContext, id: string, confirmCode: string): Promise<{ name: string }> {
  const g = await lockArchived(tx, id);
  confirmMatches(confirmCode, g.code, g.name);
  await tx.update(garage).set({ deletedAt: null }).where(eq(garage.id, id));
  await logPlatformActivity(tx, ctx, id, {
    action: "status_change",
    entityType: "garage",
    entityId: id,
    summary: `Restored ${g.name} (${g.code}) from the archive`,
    before: { archived: true },
    after: { archived: false },
  });
  return { name: g.name };
}

/**
 * Erase: deletes an archived garage and everything it owns, in one transaction. Rows whose
 * links block a delete (jobs, invoices and payments point at customers, branches and parts)
 * go first, in dependency order; the garage delete then cascades through the rest. Logins
 * that belonged only to this garage are deleted too; anyone who also works at another
 * garage or in the CarVolf console keeps their login. Cannot be undone except from a
 * database backup.
 */
export async function eraseGarage(tx: Tx, ctx: PlatformContext, id: string, confirmCode: string): Promise<{ name: string; code: string; logins: number }> {
  const g = await lockArchived(tx, id);
  confirmMatches(confirmCode, g.code, g.name);

  // Logins used only here: staff of this garage with no other garage and no console access.
  // Correlated subqueries name the outer column in full ("user"."id"); see CLAUDE.md.
  const onlyHere = await tx
    .selectDistinct({ id: user.id })
    .from(user)
    .innerJoin(staff, and(eq(staff.userId, user.id), eq(staff.garageId, id)))
    .where(
      and(
        sql`not exists (select 1 from "staff" "other" where "other"."user_id" = "user"."id" and "other"."garage_id" <> ${id})`,
        sql`not exists (select 1 from ${platformAdmin} where ${platformAdmin.userId} = "user"."id")`,
      ),
    );

  // tenant-scope: every delete below is scoped to this one garage id.
  await tx.delete(payment).where(eq(payment.garageId, id));
  await tx.delete(invoice).where(eq(invoice.garageId, id));
  await tx.delete(supplierPayment).where(eq(supplierPayment.garageId, id));
  await tx.delete(supplierCreditAllocation).where(eq(supplierCreditAllocation.garageId, id));
  await tx.delete(supplierBill).where(eq(supplierBill.garageId, id));
  await tx.delete(supplierReturn).where(eq(supplierReturn.garageId, id));
  await tx.delete(stockTransfer).where(eq(stockTransfer.garageId, id));
  await tx.delete(stockMovement).where(eq(stockMovement.garageId, id));
  await tx.delete(purchaseOrder).where(eq(purchaseOrder.garageId, id));
  await tx.delete(job).where(eq(job.garageId, id));
  await tx.delete(vehicleOwnership).where(eq(vehicleOwnership.garageId, id));
  await tx.delete(vehicle).where(eq(vehicle.garageId, id));
  await tx.delete(customer).where(eq(customer.garageId, id));
  await tx.delete(part).where(eq(part.garageId, id));
  await tx.delete(supplier).where(eq(supplier.garageId, id));
  await tx.delete(garage).where(eq(garage.id, id));
  if (onlyHere.length) await tx.delete(user).where(inArray(user.id, onlyHere.map((u) => u.id)));

  // The garage's own trail went with it; this platform-level entry records the erase.
  await logPlatformActivity(tx, ctx, null, {
    action: "delete",
    entityType: "garage",
    entityId: id,
    summary: `Erased ${g.name} (${g.code}) and all its data${onlyHere.length ? `, with ${onlyHere.length} ${onlyHere.length === 1 ? "login" : "logins"} used only there` : ""}`,
    before: { name: g.name, code: g.code },
    after: null,
  });
  return { name: g.name, code: g.code, logins: onlyHere.length };
}

// ---------- Temporary password ----------

/**
 * Gives the garage owner a temporary password that CarVolf reads out or sends to them. They
 * must replace it at their next sign-in (user.must_change_password; every guard in
 * session.ts enforces it). Existing sessions are signed out and any unused set-password link
 * stops working. Refused for someone who is also a CarVolf admin: console logins are managed
 * under Admin Users, not through a garage.
 */
export async function setOwnerTemporaryPassword(
  tx: Tx,
  ctx: PlatformContext,
  garageId: string,
  hash: (password: string) => Promise<string>,
): Promise<{ name: string; email: string; password: string }> {
  const [g] = await tx.select({ id: garage.id }).from(garage).where(and(eq(garage.id, garageId), isNull(garage.deletedAt)));
  if (!g) throw new GarageStatusError("This garage no longer exists.");
  const owner = await ownerStaff(tx, garageId);
  if (!owner) throw new GarageStatusError("This garage has no active Garage Admin.");
  if (!owner.userId) throw new GarageStatusError(`${owner.name} has no login yet. Use New Owner Link to create one first.`);
  const [u] = await tx.select({ id: user.id, email: user.email }).from(user).where(eq(user.id, owner.userId)).for("update");
  if (!u) throw new GarageStatusError(`${owner.name} has no login yet. Use New Owner Link to create one first.`);
  const [consoleAdmin] = await tx.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, u.id));
  if (consoleAdmin) throw new GarageStatusError(`${owner.name} is also a CarVolf admin. Manage their login from Admin Users.`);

  const password = temporaryPassword();
  const hashed = await hash(password);
  const [credential] = await tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, u.id), eq(account.providerId, "credential")));
  if (credential) await tx.update(account).set({ password: hashed, updatedAt: new Date() }).where(eq(account.id, credential.id));
  else await tx.insert(account).values({ id: randomUUID(), accountId: u.id, providerId: "credential", userId: u.id, password: hashed });
  await tx.update(user).set({ mustChangePassword: true }).where(eq(user.id, u.id));
  const ended = await tx.delete(session).where(eq(session.userId, u.id)).returning({ id: session.id });
  // A credential change: every session ends, in both apps (G5, G6).
  // A new password also ends "Trust this device": the next console sign-in asks for a code.
  await forgetTrustedDevices(tx, [u.id]);
  await recordSecurityEvent(tx, { event: "password_changed", userId: u.id, actorId: ctx.user.id, detail: { temporary: true, sessionsEnded: ended.length } });
  await tx.delete(verification).where(eq(verification.identifier, inviteIdentifier(u.id)));
  // The garage sees who did this and when; the password itself is never stored or logged.
  await logPlatformActivity(tx, ctx, garageId, {
    action: "update",
    entityType: "staff",
    entityId: owner.id,
    summary: `Set a temporary password for ${owner.name}; they must change it at next sign-in`,
  });
  return { name: owner.name, email: u.email, password };
}

// ---------- Team and branches, edited from the console ----------

/** A member or branch change the form shows next to a field. */
export class GarageEditError extends Error {
  constructor(
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = "GarageEditError";
  }
}

/**
 * Edits one team member from the console: name, mobile, email, role and whether they're
 * active. Unlike the garage's own Staff screen, CarVolf may change the email of someone who has
 * a login: it becomes their new sign-in ID. Keeps the garage app's rules: one working Garage
 * Admin must remain, and activating someone respects the plan's staff limit.
 */
export async function updateGarageMember(tx: Tx, ctx: PlatformContext, garageId: string, staffId: string, v: GarageMemberValues): Promise<{ name: string }> {
  const [g] = await tx.select({ id: garage.id }).from(garage).where(and(eq(garage.id, garageId), isNull(garage.deletedAt)));
  if (!g) throw new GarageStatusError("This garage no longer exists.");
  const [before] = await tx
    .select()
    .from(staff)
    .where(and(eq(staff.id, staffId), eq(staff.garageId, garageId), isNull(staff.deletedAt)))
    .for("update");
  if (!before) throw new GarageStatusError("This team member no longer exists.");
  const [r] = await tx.select({ id: role.id, key: role.key, name: role.name }).from(role).where(and(eq(role.id, v.roleId), eq(role.garageId, garageId)));
  if (!r) throw new GarageEditError("Check the highlighted fields.", { roleId: ["Choose a role from this garage."] });

  const email = v.email ?? null;
  const emailChanged = (before.email ?? null) !== email;
  if (emailChanged && before.userId) {
    if (!email) throw new GarageEditError("Check the highlighted fields.", { email: ["They sign in with their email. Enter one."] });
    const [consoleAdmin] = await tx.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, before.userId));
    if (consoleAdmin) throw new GarageEditError("Check the highlighted fields.", { email: ["This login is also a CarVolf admin. Change it under Admin Users."] });
    const [taken] = await tx
      .select({ id: user.id })
      .from(user)
      .where(and(sql`lower(${user.email}) = ${email.toLowerCase()}`, sql`${user.id} <> ${before.userId}`));
    if (taken) throw new GarageEditError("Check the highlighted fields.", { email: ["Another login already uses this email."] });
  }

  const members = await adminCandidates(tx, garageId);
  if (breaksLastAdmin(members, staffId, { roleKey: r.key, status: v.status })) {
    throw new GarageStatusError("At least one active Garage Admin with a login must remain. Give another person that role first.");
  }
  // Only when this edit adds someone to the count (activated, or moved off Garage Admin).
  const [prevRole] = before.roleId ? await tx.select({ key: role.key }).from(role).where(and(eq(role.id, before.roleId), eq(role.garageId, garageId))) : [];
  const wasCounted = before.status === "active" && countsTowardStaffLimit(prevRole?.key);
  if (v.status === "active" && countsTowardStaffLimit(r.key) && !wasCounted) {
    const head = await staffHeadcount(garageId, tx);
    if (atStaffLimit(head.active, head.maxStaff)) throw new GarageStatusError(`The plan allows ${head.maxStaff} active staff. Change the plan or deactivate someone first.`);
  }

  const next = { name: v.name, phone: v.phone, email, roleId: v.roleId, status: v.status };
  const changed = Object.fromEntries(Object.entries(next).filter(([k, val]) => (before[k as keyof typeof before] ?? null) !== val));
  if (!Object.keys(changed).length) throw new GarageEditError("Nothing changed.");
  await tx.update(staff).set({ ...next, updatedAt: new Date() }).where(and(eq(staff.id, staffId), eq(staff.garageId, garageId)));
  if (before.userId && emailChanged) {
    await tx.update(user).set({ email: email!, emailVerified: false, updatedAt: new Date() }).where(eq(user.id, before.userId));
  }
  if (before.userId && v.name !== before.name) await tx.update(user).set({ name: v.name, updatedAt: new Date() }).where(eq(user.id, before.userId));
  // A deactivated person loses access at once rather than when their session expires.
  // Disabled: signed out of the garage app unless they work at another garage; their console session, if any, stays (G5).
  if (before.userId && v.status === "disabled" && before.status !== "disabled") await revokeLostGarageAccess(tx, [before.userId], { reason: "garage_member_disabled", actorId: ctx.user.id });

  const prev = Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before] ?? null]));
  await logPlatformActivity(tx, ctx, garageId, {
    action: "update",
    entityType: "staff",
    entityId: staffId,
    summary: `Edited ${v.name} (${before.employeeCode})${emailChanged && before.userId ? `; sign-in email is now ${email}` : ""}`,
    before: prev,
    after: changed,
  });
  return { name: v.name };
}

/** Edits one branch's name, contacts, GSTIN and address from the console. */
export async function updateGarageBranch(tx: Tx, ctx: PlatformContext, garageId: string, branchId: string, v: GarageBranchValues): Promise<{ name: string }> {
  const [b] = await tx
    .select()
    .from(branch)
    .where(and(eq(branch.id, branchId), eq(branch.garageId, garageId), isNull(branch.deletedAt)))
    .for("update");
  if (!b) throw new GarageStatusError("This branch no longer exists.");
  const errors: Record<string, string[]> = {};
  const [st] = await tx.select({ name: state.name, gstCode: state.gstCode }).from(state).where(eq(state.id, v.stateId));
  if (!st) errors.stateId = ["Choose a state from the list."];
  if (v.cityId) {
    const [c] = await tx.select({ id: city.id }).from(city).where(and(eq(city.id, v.cityId), eq(city.stateId, v.stateId)));
    if (!c) errors.cityId = ["Choose a city in the selected state."];
  }
  if (st && v.gstin && v.gstin.slice(0, 2) !== st.gstCode) errors.gstin = [`This GSTIN is registered in another state. GSTINs in ${st.name} start with ${st.gstCode}.`];
  if (Object.keys(errors).length) throw new GarageEditError("Check the highlighted fields.", errors);

  const next = {
    name: v.name,
    phone: v.phone ?? null,
    email: v.email ?? null,
    gstin: v.gstin ?? null,
    addressLine1: v.addressLine1,
    addressLine2: v.addressLine2 ?? null,
    stateId: v.stateId,
    cityId: v.cityId ?? null,
    pincode: v.pincode ?? null,
  };
  const changed = Object.fromEntries(Object.entries(next).filter(([k, val]) => (b[k as keyof typeof b] ?? null) !== val));
  if (!Object.keys(changed).length) throw new GarageEditError("Nothing changed.");
  await tx.update(branch).set({ ...next, updatedAt: new Date() }).where(and(eq(branch.id, branchId), eq(branch.garageId, garageId)));
  await logPlatformActivity(tx, ctx, garageId, {
    action: "update",
    entityType: "branch",
    entityId: branchId,
    summary: `Edited branch ${v.name} (${b.code})`,
    before: Object.fromEntries(Object.keys(changed).map((k) => [k, b[k as keyof typeof b] ?? null])),
    after: changed,
  });
  return { name: v.name };
}

/**
 * Services tab: which service categories the garage offers. Unticked categories are stored as
 * exclusions; the sync then adds the plan's services in re-ticked categories and switches off the
 * garage's copies in unticked ones (copies are never deleted: old documents point at them).
 */
export async function setGarageServiceCategories(tx: Tx, ctx: PlatformContext, garageId: string, categoryIds: string[]): Promise<{ name: string }> {
  const [g] = await tx.select({ id: garage.id, name: garage.name }).from(garage).where(and(eq(garage.id, garageId), isNull(garage.deletedAt))).for("update");
  if (!g) throw new GarageStatusError("This garage no longer exists.");
  const all = await tx.select({ id: serviceCategory.id, name: serviceCategory.name }).from(serviceCategory);
  const known = new Set(all.map((c) => c.id));
  const ticked = new Set(categoryIds);
  if ([...ticked].some((id) => !known.has(id))) throw new GarageEditError("Some categories no longer exist. Reload the page and try again.");
  // tenant-scope: one garage's exclusions
  const before = await tx
    .select({ id: garageServiceCategoryExclusion.categoryId })
    .from(garageServiceCategoryExclusion)
    .where(eq(garageServiceCategoryExclusion.garageId, garageId));
  const wasExcluded = new Set(before.map((r) => r.id));
  const excluded = all.filter((c) => !ticked.has(c.id));
  const added = all.filter((c) => wasExcluded.has(c.id) && ticked.has(c.id)).map((c) => c.name);
  const removed = excluded.filter((c) => !wasExcluded.has(c.id)).map((c) => c.name);
  if (!added.length && !removed.length) throw new GarageEditError("Nothing changed.");

  await tx.delete(garageServiceCategoryExclusion).where(eq(garageServiceCategoryExclusion.garageId, garageId));
  if (excluded.length) await tx.insert(garageServiceCategoryExclusion).values(excluded.map((c) => ({ garageId, categoryId: c.id })));
  const synced = await syncGarageServices(tx, garageId);

  const parts = [added.length ? `added ${added.join(", ")}` : null, removed.length ? `removed ${removed.join(", ")}` : null].filter(Boolean);
  await logPlatformActivity(tx, ctx, garageId, {
    action: "update",
    entityType: "garage",
    entityId: garageId,
    summary: `Service categories: ${parts.join("; ")}`,
    before: { excludedCategories: [...wasExcluded] },
    after: { excludedCategories: excluded.map((c) => c.id), servicesAdded: synced.added, servicesUpdated: synced.updated },
  });
  return { name: g.name };
}
