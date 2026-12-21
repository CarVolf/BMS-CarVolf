"use server";

import { cookies } from "next/headers";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../../server/db";
import { directoryGrant } from "@bms-carvolf/database/schema";
import { directoryEnabled } from "../../../env";
import { assertPlatform, ForbiddenError } from "../../../server/auth/session";
import { recordSecurityEvent } from "../../../server/auth/security-events";
import { logPlatformActivity } from "../../../server/platform-audit";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { DIRECTORY_COOKIE } from "./access";
import { DIRECTORY_GRANT_MINUTES, openDirectorySchema, type OpenDirectoryInput } from "./schemas";

const COOKIE = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/admin/directory", maxAge: DIRECTORY_GRANT_MINUTES * 60 };

/**
 * Open the customer directory: a Super Admin gives a reason and gets DIRECTORY_GRANT_MINUTES of
 * access to every garage's vehicles and customers (docs/security/rbac-permission-matrix.md →
 * Directory). Ends any other open grant of theirs; the cookie carries only the new row's id.
 */
export async function openDirectory(input: OpenDirectoryInput): Promise<ActionResult> {
  if (!directoryEnabled()) return { ok: false, message: "The directory is switched off." };
  let ctx;
  try {
    ctx = await assertPlatform(undefined, { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  const parsed = openDirectorySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { reason } = parsed.data;

  const grant = await db.transaction(async (tx) => {
    const replaced = await tx
      .update(directoryGrant)
      .set({ endedAt: new Date(), endReason: "replaced" })
      .where(and(eq(directoryGrant.adminUserId, ctx.user.id), isNull(directoryGrant.endedAt)))
      .returning({ id: directoryGrant.id });
    for (const r of replaced) await recordSecurityEvent(tx, { event: "directory_closed", userId: ctx.user.id, detail: { grantId: r.id, reason: "replaced" } });
    const [row] = await tx
      .insert(directoryGrant)
      .values({ adminUserId: ctx.user.id, reason, expiresAt: new Date(Date.now() + DIRECTORY_GRANT_MINUTES * 60_000) })
      .returning({ id: directoryGrant.id, expiresAt: directoryGrant.expiresAt });
    await logPlatformActivity(tx, ctx, null, {
      action: "view",
      entityType: "directory",
      entityId: row!.id,
      summary: `Opened the customer directory for ${DIRECTORY_GRANT_MINUTES} minutes: ${reason}`,
      after: { directoryGrantId: row!.id, reason, expiresAt: row!.expiresAt.toISOString() },
    });
    await recordSecurityEvent(tx, { event: "directory_opened", userId: ctx.user.id, detail: { grantId: row!.id, minutes: DIRECTORY_GRANT_MINUTES } });
    return row!;
  });

  (await cookies()).set(DIRECTORY_COOKIE, grant.id, COOKIE);
  return { ok: true, data: undefined, message: `Directory open for ${DIRECTORY_GRANT_MINUTES} minutes.` };
}

/** Close the directory: ends the open grant and removes the cookie. */
export async function exitDirectory(): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertPlatform(undefined, { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  await db.transaction(async (tx) => {
    const ended = await tx
      .update(directoryGrant)
      .set({ endedAt: new Date(), endReason: "exited" })
      .where(and(eq(directoryGrant.adminUserId, ctx.user.id), isNull(directoryGrant.endedAt)))
      .returning({ id: directoryGrant.id });
    for (const r of ended) {
      await logPlatformActivity(tx, ctx, null, { action: "update", entityType: "directory", entityId: r.id, summary: "Closed the customer directory" });
      await recordSecurityEvent(tx, { event: "directory_closed", userId: ctx.user.id, detail: { grantId: r.id, reason: "exited" } });
    }
  });
  (await cookies()).delete({ name: DIRECTORY_COOKIE, path: "/admin/directory" });
  return { ok: true, data: undefined, message: "Directory closed." };
}
