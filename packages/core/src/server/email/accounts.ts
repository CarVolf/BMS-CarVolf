import "server-only";
import { INVITE_TTL_MS } from "../../features/staff/invite-token";
import { sendEmail } from "./send";
import { inviteEmail, passwordResetEmail } from "./templates";

/*
 * Account emails: sent in the same request as the action that made the link (the plain token
 * only exists then), after its transaction. The screen still shows the link to copy, and says
 * whether the email went.
 */

export async function emailInvite(p: { to: string | null | undefined; name: string; garageName: string | null; roleName: string; url: string }): Promise<boolean> {
  if (!p.to) return false;
  const mail = inviteEmail({ name: p.name, garageName: p.garageName, roleName: p.roleName, url: p.url, validForMs: INVITE_TTL_MS });
  return (await sendEmail({ ...mail, to: p.to, tag: p.garageName ? "invite" : "console_invite" })).sent;
}

export async function emailPasswordReset(p: { to: string | null | undefined; name: string; url: string; requestedBy: string }): Promise<boolean> {
  if (!p.to) return false;
  const mail = passwordResetEmail({ name: p.name, url: p.url, validForMs: INVITE_TTL_MS, requestedBy: p.requestedBy });
  return (await sendEmail({ ...mail, to: p.to, tag: "password_reset" })).sent;
}

/** A reset link the person asked for themselves on the Forgot Password page (features/account/password-reset). */
export async function emailSelfServiceReset(p: { to: string; name: string; url: string; validForMs: number; app: "garage" | "console" }): Promise<boolean> {
  const mail = passwordResetEmail({ name: p.name, url: p.url, validForMs: p.validForMs, selfService: true, app: p.app });
  return (await sendEmail({ ...mail, to: p.to, tag: "password_reset_self" })).sent;
}

/** The note under a link the screen shows once. */
export const linkNote = (emailedTo: string | null) =>
  emailedTo
    ? `Emailed to ${emailedTo}. You can also send this link yourself; it works once and expires in 72 hours.`
    : "Send this link to them. It works once and expires in 72 hours.";
