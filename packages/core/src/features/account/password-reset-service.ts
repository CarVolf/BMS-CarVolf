import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { garage, platformAdmin, staff, user, verification } from "@bms-carvolf/database/schema";
import { signInRefusal, type Surface } from "@bms-carvolf/authorization/surface";
import { db } from "../../server/db";
import { surfaceAuthUrl } from "../../env";
import { recordSecurityEventSafely } from "../../server/auth/security-events";
import { emailSelfServiceReset } from "../../server/email/accounts";
import { log } from "../../server/observability/logger";
import { hashInviteToken, newInviteToken } from "../staff/invite-token";
import { RESET_TTL_MS, resetIdentifier, resetPasswordUrl } from "./password-reset";

/**
 * Whether this person could sign in on this surface: the same rule as sign-in (signInRefusal, G3).
 * Active staff in a live garage for the garage app, an active console admin for the console.
 * Disabled staff and invited admins get no reset link.
 */
async function canSignIn(userId: string, surface: Surface): Promise<boolean> {
  const [[admin], [member]] = await Promise.all([
    db.select({ status: platformAdmin.status }).from(platformAdmin).where(eq(platformAdmin.userId, userId)),
    db
      .select({ id: staff.id })
      .from(staff)
      .innerJoin(garage, eq(staff.garageId, garage.id))
      .where(and(eq(staff.userId, userId), eq(staff.status, "active"), isNull(staff.deletedAt), isNull(garage.deletedAt))) // tenant-scope: by the person asking, across their garages
      .limit(1),
  ]);
  if (surface === "all") return Boolean(member) || admin?.status === "active";
  return signInRefusal(surface, { consoleAdmin: admin?.status ?? null, garageStaff: Boolean(member) }) === null;
}

/**
 * Makes and emails a reset link for this address, when it belongs to someone who can sign in here.
 * Runs after the Forgot Password answer has gone (next/server `after`), so neither the answer nor
 * its timing says whether the address has an account. Any earlier reset link for the person stops
 * working; a pending invite link is left alone. Never throws.
 *
 * The link's origin is the surface's configured address (surfaceAuthUrl), never the request's Host
 * header, so a forged Host can't point the emailed link at another site.
 */
export async function issueSelfServiceReset(email: string, surface: Surface, headers: Pick<Headers, "get">): Promise<void> {
  const normalized = email.trim().toLowerCase();
  try {
    const [person] = await db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.email, normalized)).limit(1);
    if (!person) {
      await recordSecurityEventSafely({ event: "password_reset_requested", email: normalized, headers, detail: { sent: false, reason: "unknown_email" } });
      return;
    }
    if (!(await canSignIn(person.id, surface))) {
      await recordSecurityEventSafely({ event: "password_reset_requested", userId: person.id, headers, detail: { sent: false, reason: "no_access" } });
      return;
    }

    const token = newInviteToken();
    await db.transaction(async (tx) => {
      await tx.delete(verification).where(eq(verification.identifier, resetIdentifier(person.id)));
      await tx.insert(verification).values({
        id: crypto.randomUUID(),
        identifier: resetIdentifier(person.id),
        value: hashInviteToken(token),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
      });
    });
    const url = resetPasswordUrl(new URL(surfaceAuthUrl(surface)).origin, token, person.id);
    const sent = await emailSelfServiceReset({ to: person.email, name: person.name, url, validForMs: RESET_TTL_MS, app: surface === "console" ? "console" : "garage" });
    await recordSecurityEventSafely({ event: "password_reset_requested", userId: person.id, headers, detail: { sent, ...(sent ? {} : { reason: "email_failed" }) } });
  } catch (err) {
    log.error("password_reset.issue_failed", { error: err instanceof Error ? err : String(err) });
  }
}
