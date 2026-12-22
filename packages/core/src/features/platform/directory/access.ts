import "server-only";
import { notFound, redirect } from "next/navigation";
import { directoryEnabled } from "../../../env";
import { assertPlatform, ForbiddenError, requirePlatform, type PlatformContext } from "../../../server/auth/session";

/**
 * Directory pages: the switch must be on (else 404), and the person a Super Admin (others go back
 * to the console).
 */
export async function requireDirectoryPage(): Promise<PlatformContext> {
  if (!directoryEnabled()) notFound();
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") redirect("/admin");
  return ctx;
}

/**
 * Every directory read: switch on, and a signed-in Super Admin. Throws otherwise, so a query can
 * never run for anyone else even if a page forgets to check.
 */
export async function assertDirectoryAccess(): Promise<PlatformContext> {
  if (!directoryEnabled()) throw new ForbiddenError();
  // Refuses the garage app, a pending password or two-step set-up, and anyone but a Super Admin.
  return assertPlatform(undefined, { superAdmin: true });
}
