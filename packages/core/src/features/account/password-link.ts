import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { account, session, verification } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../server/db/types";
import { forgetTrustedDevices } from "../../server/auth/revoke";

/**
 * Uses up a one-time password link: deletes its verification row only if the token's hash matches
 * and it hasn't expired (DELETE … RETURNING, so two submissions can't both use it). True when it was
 * there. Call inside the transaction that saves the password, so a failure leaves the link usable.
 */
export async function consumePasswordLink(tx: DbOrTx, identifier: string, tokenHash: string): Promise<boolean> {
  const [consumed] = await tx
    .delete(verification)
    .where(and(eq(verification.identifier, identifier), eq(verification.value, tokenHash), gt(verification.expiresAt, new Date())))
    .returning({ id: verification.id });
  return Boolean(consumed);
}

/**
 * Saves a new password (already hashed) for this person and ends what the old one opened: every
 * session in both apps and every "Trust this device". Returns how many sessions ended. Used by the
 * invite / admin reset link and the self-service reset link, inside their transaction.
 */
export async function replacePassword(tx: DbOrTx, userId: string, hashed: string): Promise<{ sessionsEnded: number }> {
  const [credential] = await tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
  if (credential) await tx.update(account).set({ password: hashed, updatedAt: new Date() }).where(eq(account.id, credential.id));
  else await tx.insert(account).values({ id: randomUUID(), userId, providerId: "credential", accountId: userId, password: hashed });
  const ended = await tx.delete(session).where(eq(session.userId, userId)).returning({ id: session.id });
  await forgetTrustedDevices(tx, [userId]);
  return { sessionsEnded: ended.length };
}
