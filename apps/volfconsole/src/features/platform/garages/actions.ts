"use server";

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { account, staff, verification } from "@bms-carvolf/database/schema";
import type { Tx } from "@/server/db/types";
import { assertPlatform, ForbiddenError, type PlatformContext } from "@/server/auth/session";
import { logPlatformActivity } from "@/server/platform-audit";
import { fieldErrorsFrom, type ActionResult } from "@/lib/action";
import { garageAppUrl } from "@/env";
import { hashInviteToken, INVITE_TTL_MS, inviteIdentifier, newInviteToken, setPasswordUrl } from "@/features/staff/invite-token";
import { createGarage, ownerStaff, prepareLogins, rollbackLogins } from "@/features/platform/provision";
import { cancelSubscription, changePlan, extendTrial, SubscriptionError } from "@/features/platform/subscriptions";
import { betterAuthDirectory } from "./login-directory";
import { auth } from "@/server/auth/auth";
import {
  approvePendingGarage,
  archiveGarage,
  changeGarageStatus,
  ConfirmCodeError,
  eraseGarage,
  GarageDetailsError,
  GarageEditError,
  GarageStatusError,
  restoreGarage,
  setGarageServiceCategories,
  setOwnerTemporaryPassword,
  updateGarageBranch,
  updateGarageDetails,
  updateGarageMember,
} from "./service";
import {
  archiveGarageSchema,
  cancelSubscriptionSchema,
  eraseGarageSchema,
  garageBranchSchema,
  garageDetailsSchema,
  garageMemberSchema,
  garageServiceCategoriesSchema,
  restoreGarageSchema,
  type ArchiveGarageInput,
  type EraseGarageInput,
  type GarageBranchInput,
  type GarageDetailsInput,
  type GarageMemberInput,
  type GarageServiceCategoriesInput,
  type RestoreGarageInput,
  changePlanSchema,
  extendTrialSchema,
  garageStatusSchema,
  provisionSchema,
  type CancelSubscriptionInput,
  type ChangePlanInput,
  type ExtendTrialInput,
  type GarageStatusInput,
  type ProvisionInput,
} from "./schemas";
import { limitByUser, RATE_LIMITS, tooManyMessage } from "@/server/rate-limit";

export type InviteLink = { name: string; email: string; roleName: string; url: string | null; message: string };

const INVITE_NOTE = "Share this link on WhatsApp. It works once and expires in 72 hours.";

/**
 * A set-password link signs in as that person until they use it, so only Super Admins see it
 * (finding F-06, user decision 3 Dec 2026; ported from apps/garage, which also emails it).
 */
function inviteLinkFor(role: string, url: string): { url: string | null; message: string } {
  if (role === "super_admin") return { url, message: INVITE_NOTE };
  return { url: null, message: "Login created. Only a Super Admin can see set-password links: ask one to resend the invite and pass the link on." };
}
const EXISTING_NOTE = "Already has a CarVolf password and signs in with it.";

async function guard(opts: { superAdmin?: boolean } = {}): Promise<PlatformContext | ActionResult<never>> {
  try {
    return await assertPlatform("garages", opts);
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
}
const denied = (v: PlatformContext | ActionResult<never>): v is ActionResult<never> => "ok" in v;
const UUID = /^[0-9a-f-]{36}$/i;

/** Wizard: everything in one go. Invite links are returned once and never stored in plain text. */
export async function createGarageAction(
  input: ProvisionInput,
): Promise<ActionResult<{ garageId: string; code: string; name: string; status: string; invites: InviteLink[] }>> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  const limited = await limitByUser("invite", ctx.user.id, RATE_LIMITS.inviteUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "invite links") };
  const parsed = provisionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };

  const outcome = await createGarage(db, ctx, parsed.data, await betterAuthDirectory());
  if (!outcome.ok) return outcome;
  const r = outcome.result;
  return {
    ok: true,
    data: {
      garageId: r.garageId,
      code: r.code,
      name: r.name,
      status: r.status,
      invites: r.invites.map((i) => ({
        name: i.name,
        email: i.email,
        roleName: i.roleName,
        ...(i.token ? inviteLinkFor(ctx.platform.role, setPasswordUrl(garageAppUrl(), i.token, i.userId)) : { url: null, message: EXISTING_NOTE }),
      })),
    },
    message: `${r.name} created as ${r.code}.`,
  };
}

/** Pending → trial or active (matching the subscription). */
export async function approveGarage(id: string): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  try {
    const r = await db.transaction((tx) => approvePendingGarage(tx, ctx, id));
    return { ok: true, data: undefined, message: `${r.name} approved.` };
  } catch (err) {
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
}

/** Activate (back to trial/active), deactivate or suspend. requireGarage refuses inactive and suspended garages. */
export async function setGarageStatus(id: string, input: GarageStatusInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const parsed = garageStatusSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { status, reason } = parsed.data;
  try {
    await db.transaction((tx) => changeGarageStatus(tx, ctx, id, status, reason));
  } catch (err) {
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, data: undefined, message: status === "active" ? "Garage activated." : status === "inactive" ? "Garage deactivated." : "Garage suspended." };
}

/** Profile and primary-branch address, saved directly by CarVolf and logged in the garage's history. */
export async function saveGarageDetails(id: string, input: GarageDetailsInput): Promise<ActionResult> {
  const ctx = await guard({ superAdmin: true });
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const parsed = garageDetailsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => updateGarageDetails(tx, ctx, id, parsed.data));
    return { ok: true, data: undefined, message: `${r.name} updated.` };
  } catch (err) {
    if (err instanceof GarageDetailsError) return { ok: false, message: err.message, fieldErrors: err.fieldErrors };
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
}

/** Archive, Restore and Erase: Super Admin only, confirmed by typing the garage code. */
async function runLifecycle<T>(id: string, work: (ctx: PlatformContext) => Promise<T>, done: (r: T) => string): Promise<ActionResult> {
  const ctx = await guard({ superAdmin: true });
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  try {
    const r = await work(ctx);
    return { ok: true, data: undefined, message: done(r) };
  } catch (err) {
    if (err instanceof ConfirmCodeError) return { ok: false, message: err.message, fieldErrors: { confirmCode: [err.message] } };
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function archiveGarageAction(id: string, input: ArchiveGarageInput): Promise<ActionResult> {
  const parsed = archiveGarageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { confirmCode, reason } = parsed.data;
  return runLifecycle(id, (ctx) => db.transaction((tx) => archiveGarage(tx, ctx, id, confirmCode, reason)), (r) => `${r.name} archived. Restore it from Garages → Archived.`);
}

export async function restoreGarageAction(id: string, input: RestoreGarageInput): Promise<ActionResult> {
  const parsed = restoreGarageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runLifecycle(id, (ctx) => db.transaction((tx) => restoreGarage(tx, ctx, id, parsed.data.confirmCode)), (r) => `${r.name} restored.`);
}

export async function eraseGarageAction(id: string, input: EraseGarageInput): Promise<ActionResult> {
  const parsed = eraseGarageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runLifecycle(
    id,
    (ctx) => db.transaction((tx) => eraseGarage(tx, ctx, id, parsed.data.confirmCode)),
    (r) => `${r.name} (${r.code}) and all its data erased.`,
  );
}

async function runSubscription(work: (tx: Tx) => Promise<unknown>, success: string): Promise<ActionResult> {
  try {
    await db.transaction(work);
    return { ok: true, data: undefined, message: success };
  } catch (err) {
    if (err instanceof SubscriptionError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function changeGaragePlan(id: string, input: ChangePlanInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const parsed = changePlanSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  return runSubscription((tx) => changePlan(tx, { kind: "platform", ctx }, id, v.planId, v.cycle, { note: v.note }), "Plan changed.");
}

export async function extendGarageTrial(id: string, input: ExtendTrialInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const parsed = extendTrialSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runSubscription((tx) => extendTrial(tx, { kind: "platform", ctx }, id, parsed.data.days), `Trial extended by ${parsed.data.days} days.`);
}

export async function cancelGarageSubscription(id: string, input: CancelSubscriptionInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const parsed = cancelSubscriptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runSubscription((tx) => cancelSubscription(tx, { kind: "platform", ctx }, id, parsed.data.reason), "Subscription cancelled.");
}

/** A fresh one-time link for the owner (replaces any unused one). Refused once they have a password. */
export async function resendOwnerInvite(id: string): Promise<ActionResult<InviteLink>> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  const limited = await limitByUser("invite", ctx.user.id, RATE_LIMITS.inviteUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "invite links") };
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const owner = await ownerStaff(db, id);
  if (!owner) return { ok: false, message: "This garage has no active Garage Admin." };

  let userId = owner.userId;
  const directory = await betterAuthDirectory();
  let prepared: Awaited<ReturnType<typeof prepareLogins>> | null = null;
  if (userId) {
    const [pw] = await db
      .select({ ok: sql<boolean>`true` })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, "credential"), sql`${account.password} is not null`))
      .limit(1);
    if (pw) return { ok: false, message: `${owner.name} has already set a password. They can sign in with it.` };
  } else {
    if (!owner.email) return { ok: false, message: "The owner has no email. Add one from the garage's Staff screen first." };
    prepared = await prepareLogins(db, directory, [{ field: "email", name: owner.name, email: owner.email }]);
    if (!prepared.ok) return { ok: false, message: prepared.fieldErrors.email?.[0] ?? prepared.message };
    const login = prepared.logins[0]!;
    if (!login.issueToken) {
      await db.update(staff).set({ userId: login.userId }).where(and(eq(staff.id, owner.id), eq(staff.garageId, id)));
      return { ok: true, data: { name: owner.name, email: owner.email, roleName: "Garage Admin", url: null, message: EXISTING_NOTE } };
    }
    userId = login.userId;
  }

  const token = newInviteToken();
  const linkedUserId = userId;
  try {
    await db.transaction(async (tx) => {
      if (!owner.userId) await tx.update(staff).set({ userId: linkedUserId }).where(and(eq(staff.id, owner.id), eq(staff.garageId, id)));
      await tx.delete(verification).where(eq(verification.identifier, inviteIdentifier(linkedUserId)));
      await tx.insert(verification).values({
        id: randomUUID(),
        identifier: inviteIdentifier(linkedUserId),
        value: hashInviteToken(token),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });
      await logPlatformActivity(tx, ctx, id, { action: "update", entityType: "staff", entityId: owner.id, summary: `Issued a new set-password link for ${owner.name}` });
    });
  } catch (err) {
    if (prepared?.ok) await rollbackLogins(db, directory, prepared.logins);
    throw err;
  }
  return {
    ok: true,
    data: { name: owner.name, email: owner.email ?? "", roleName: "Garage Admin", ...inviteLinkFor(ctx.platform.role, setPasswordUrl(garageAppUrl(), token, linkedUserId)) },
  };
}

/**
 * A temporary password for the garage owner, returned once for CarVolf to pass on. The owner
 * must replace it at next sign-in. Super Admin only: whoever sets it knows it until then.
 */
export async function setOwnerTemporaryPasswordAction(id: string): Promise<ActionResult<{ name: string; email: string; password: string }>> {
  const ctx = await guard({ superAdmin: true });
  if (denied(ctx)) return ctx;
  const limited = await limitByUser("invite", ctx.user.id, RATE_LIMITS.inviteUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "password changes") };
  if (!UUID.test(id)) return { ok: false, message: "This garage no longer exists." };
  const c = await auth.$context;
  try {
    const r = await db.transaction((tx) => setOwnerTemporaryPassword(tx, ctx, id, (pw) => c.password.hash(pw)));
    return { ok: true, data: r, message: `Temporary password set for ${r.name}.` };
  } catch (err) {
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
}

async function runEdit(work: () => Promise<{ name: string }>, done: (name: string) => string): Promise<ActionResult> {
  try {
    const r = await work();
    return { ok: true, data: undefined, message: done(r.name) };
  } catch (err) {
    if (err instanceof GarageEditError) return { ok: false, message: err.message, fieldErrors: err.fieldErrors };
    if (err instanceof GarageStatusError) return { ok: false, message: err.message };
    throw err;
  }
}

/** Team tab: a member's details, including their sign-in email. Super Admin only. */
export async function saveGarageMember(garageId: string, staffId: string, input: GarageMemberInput): Promise<ActionResult> {
  const ctx = await guard({ superAdmin: true });
  if (denied(ctx)) return ctx;
  if (!UUID.test(garageId) || !UUID.test(staffId)) return { ok: false, message: "This team member no longer exists." };
  const parsed = garageMemberSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runEdit(() => db.transaction((tx) => updateGarageMember(tx, ctx, garageId, staffId, parsed.data)), (name) => `${name} updated.`);
}

/** Overview → Branches: a branch's contacts, GSTIN and address. */
export async function saveGarageBranch(garageId: string, branchId: string, input: GarageBranchInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(garageId) || !UUID.test(branchId)) return { ok: false, message: "This branch no longer exists." };
  const parsed = garageBranchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runEdit(() => db.transaction((tx) => updateGarageBranch(tx, ctx, garageId, branchId, parsed.data)), (name) => `${name} updated.`);
}

/** Services tab: the service categories the garage offers. Same right as picking them in the Add Garage wizard. */
export async function saveGarageServiceCategories(garageId: string, input: GarageServiceCategoriesInput): Promise<ActionResult> {
  const ctx = await guard();
  if (denied(ctx)) return ctx;
  if (!UUID.test(garageId)) return { ok: false, message: "This garage no longer exists." };
  const parsed = garageServiceCategoriesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runEdit(() => db.transaction((tx) => setGarageServiceCategories(tx, ctx, garageId, parsed.data.categoryIds)), (name) => `${name}'s service categories updated.`);
}
