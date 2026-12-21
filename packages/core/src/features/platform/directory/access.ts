import "server-only";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { directoryGrant } from "@bms-carvolf/database/schema";
import { directoryEnabled } from "../../../env";
import { assertPlatform, ForbiddenError, requirePlatform, type PlatformContext } from "../../../server/auth/session";

/** The cookie that holds the signed-in Super Admin's directory grant id (never anything else). */
export const DIRECTORY_COOKIE = "cv_directory";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DirectoryGrant = { id: string; reason: string; expiresAt: Date };

/**
 * The directory grant in the cookie, if it is this person's, still open and unexpired (by the
 * database clock). Re-read on every request, so Exit, a newer grant or expiry ends access at once.
 */
export async function activeDirectoryGrant(userId: string): Promise<DirectoryGrant | null> {
  const id = (await cookies()).get(DIRECTORY_COOKIE)?.value;
  if (!id || !UUID.test(id)) return null;
  const [row] = await db
    .select({ id: directoryGrant.id, reason: directoryGrant.reason, expiresAt: directoryGrant.expiresAt })
    .from(directoryGrant)
    .where(and(eq(directoryGrant.id, id), eq(directoryGrant.adminUserId, userId), isNull(directoryGrant.endedAt), gt(directoryGrant.expiresAt, sql`now()`)));
  return row ?? null;
}

/**
 * Directory pages: the switch must be on (else 404), and the person a Super Admin (others go back
 * to the console). The grant may be missing: the page then asks for a reason first.
 */
export async function requireDirectoryPage(): Promise<{ ctx: PlatformContext; grant: DirectoryGrant | null }> {
  if (!directoryEnabled()) notFound();
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") redirect("/admin");
  return { ctx, grant: await activeDirectoryGrant(ctx.user.id) };
}

/**
 * Every directory read: switch on, a signed-in Super Admin, and an open grant. Throws otherwise,
 * so a query can never run outside a grant even if a page forgets to check.
 */
export async function assertDirectoryGrant(): Promise<{ ctx: PlatformContext; grant: DirectoryGrant }> {
  if (!directoryEnabled()) throw new ForbiddenError();
  // Refuses the garage app, a pending password or two-step set-up, and anyone but a Super Admin.
  const ctx = await assertPlatform(undefined, { superAdmin: true });
  const grant = await activeDirectoryGrant(ctx.user.id);
  if (!grant) throw new ForbiddenError("Open the directory with a reason first.");
  return { ctx, grant };
}
