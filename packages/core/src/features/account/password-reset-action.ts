"use server";

import { and, eq, isNull } from "drizzle-orm";
import { headers } from "next/headers";
import { after } from "next/server";
import { staff, user, verification } from "@bms-carvolf/database/schema";
import { db } from "../../server/db";
import { logActivity } from "../../server/audit";
import { auth } from "../../server/auth/auth";
import { recordSecurityEvent } from "../../server/auth/security-events";
import { limit, limitByIp, RATE_LIMITS, tooManyMessage } from "../../server/rate-limit";
import { currentSurface, runAsSurface } from "../../server/surface";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { hashInviteToken } from "../staff/invite-token";
import { setPasswordSchema, type SetPasswordInput } from "../staff/schemas";
import { consumePasswordLink, replacePassword } from "./password-link";
import { resetEmailKey, resetHelpText, resetIdentifier, selfServiceResetAvailable } from "./password-reset";
import { issueSelfServiceReset } from "./password-reset-service";
import { forgotPasswordSchema, type ForgotPasswordInput } from "./schemas";

/*
 * Self-service password reset (Forgot Password). Both actions are public: no one is signed in.
 * Off until email works (selfServiceResetAvailable); the login form then says to ask an admin.
 */

const unavailable = () => `Password reset by email isn't available yet. ${resetHelpText(currentSurface())}`;
const INVALID = "This reset link has expired or was already used. Ask for a new one from the sign-in page.";

/**
 * Asks for a reset link. The answer is the same whether or not the address has an account, and the
 * lookup and email happen after the answer has gone, so its timing says nothing either.
 */
export async function requestPasswordReset(input: ForgotPasswordInput): Promise<ActionResult> {
  if (!selfServiceResetAvailable()) return { ok: false, message: unavailable() };
  const parsed = forgotPasswordSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const email = parsed.data.email.toLowerCase();

  // Per IP, and per typed address so one inbox can't be flooded from many networks. The address
  // limit applies whether or not it has an account, so hitting it reveals nothing.
  const ip = await limitByIp("password-reset", RATE_LIMITS.passwordResetIp);
  const perEmail = await limit(`app:password-reset:email:${resetEmailKey(email)}`, RATE_LIMITS.passwordResetEmail);
  const refused = !ip.allowed ? ip : !perEmail.allowed ? perEmail : null;
  if (refused) return { ok: false, message: tooManyMessage(refused.retryAfter, "reset requests") };

  const surface = currentSurface();
  const requestHeaders = new Headers(await headers());
  after(() => runAsSurface(surface, () => issueSelfServiceReset(email, surface, requestHeaders)));
  return { ok: true, data: undefined };
}

/**
 * Sets a new password from a reset link. One transaction (as setPasswordFromInvite, G8): the link
 * is used up, the password saved, every session and trusted device ended, and the change recorded.
 * If any step fails, the link still works. Unlike an invite link it never activates a console invite.
 */
export async function resetPasswordFromLink(input: SetPasswordInput): Promise<ActionResult> {
  if (!selfServiceResetAvailable()) return { ok: false, message: unavailable() };
  const parsed = setPasswordSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { uid, token, password } = parsed.data;

  const ip = await limitByIp("reset-password", RATE_LIMITS.setPasswordIp);
  const perUser = await limit(`app:reset-password:uid:${uid}`, RATE_LIMITS.setPasswordUid);
  const refused = !ip.allowed ? ip : !perUser.allowed ? perUser : null;
  if (refused) return { ok: false, message: tooManyMessage(refused.retryAfter) };

  // Hashed before the token is checked, so a right and a wrong token take the same time.
  const hashed = await (await auth.$context).password.hash(password);

  const done = await db.transaction(async (tx) => {
    if (!(await consumePasswordLink(tx, resetIdentifier(uid), hashInviteToken(token)))) return false;
    const [person] = await tx.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.id, uid));
    if (!person) return false;
    // Any other reset link for this person stops working too.
    await tx.delete(verification).where(eq(verification.identifier, resetIdentifier(uid)));

    const { sessionsEnded } = await replacePassword(tx, uid, hashed);

    const memberships = await tx
      .select({ garageId: staff.garageId, staffId: staff.id })
      .from(staff)
      .where(and(eq(staff.userId, uid), isNull(staff.deletedAt))); // tenant-scope: by the person resetting, across their garages
    for (const m of memberships) {
      await logActivity(tx, { user: person, garage: { id: m.garageId, name: "", code: "", status: "" }, staff: null }, {
        action: "update",
        entityType: "staff",
        entityId: m.staffId,
        summary: `${person.name} reset their password from a Forgot Password link`,
      });
    }
    await recordSecurityEvent(tx, { event: "password_changed", userId: uid, detail: { via: "reset_link", sessionsEnded } });
    return true;
  });
  if (!done) return { ok: false, message: INVALID };
  return { ok: true, data: undefined };
}
