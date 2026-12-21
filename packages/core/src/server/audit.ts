import "server-only";
import { activityLog } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "./db/types";
import type { AppContext } from "./auth/session";

export type AuditAction = "create" | "update" | "delete" | "archive" | "approve" | "reject" | "void" | "export" | "status_change" | "restore" | "view";

/**
 * Append to the activity log. Call inside the same transaction as the change so the
 * trail and the data can't disagree.
 */
export async function logActivity(
  tx: DbOrTx,
  ctx: Pick<AppContext, "user" | "garage" | "staff">,
  entry: { action: AuditAction; entityType: string; entityId?: string; summary?: string; before?: unknown; after?: unknown },
) {
  await tx.insert(activityLog).values({
    garageId: ctx.garage?.id ?? null,
    actorId: ctx.user.id,
    actorLabel: ctx.staff?.roleName ? `${ctx.user.name} (${ctx.staff.roleName})` : ctx.user.name,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    summary: entry.summary,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}
