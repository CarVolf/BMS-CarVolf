import "server-only";
import type { DbOrTx } from "./db/types";
import { logActivity, type AuditAction } from "./audit";
import type { PlatformContext } from "./auth/session";

/**
 * Activity log entry for a console action. When the action is about one garage, pass its id
 * so the entry sits in that garage's trail too ("CarVolf approved the GSTIN change");
 * platform-wide changes (plans, masters, admins) pass null. The actor label says CarVolf.
 */
export async function logPlatformActivity(
  tx: DbOrTx,
  ctx: Pick<PlatformContext, "user" | "platform">,
  garageId: string | null,
  entry: { action: AuditAction; entityType: string; entityId?: string; summary?: string; before?: unknown; after?: unknown },
) {
  await logActivity(
    tx,
    { user: ctx.user, garage: garageId ? { id: garageId, name: "", code: "", status: "" } : null, staff: { id: "", name: ctx.user.name, roleKey: ctx.platform.role, roleName: ctx.platform.role === "super_admin" ? "CarVolf Super Admin" : "CarVolf Admin" } },
    entry,
  );
}
