import "server-only";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { branchProduct, garageModuleOverride, garageProduct, garageSetting, garageSubscription, notification, planModule, role, staff, staffBranch } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../server/db/types";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import { staffPermissions, type ModuleOverride } from "@bms-carvolf/authorization/access";
import { parseAlertSettings, parseWorkflowSettings } from "../settings/settings-schemas";
import type { SettingKey } from "../settings/settings-store";
import { pushEnabled, selectRecipients, type NotifyEvent, type Severity } from "./rules";

/*
 * In-app notification emitter. Called inside the business transaction after the change
 * succeeds, so a rolled-back change never notifies anyone. One query reads the candidates
 * together with the garage's module set and alert settings; one multi-row insert writes the feed.
 */

/** Who did it. `user` is null for system changes (no actor to skip). */
export type NotifyActor = { user?: { id: string } | null; garage: { id: string } };

export type NotifyInput = {
  event: NotifyEvent;
  title: string;
  body?: string | null;
  severity?: Severity;
  entityType?: string | null;
  entityId?: string | null;
  /** Recipients need "view" on this module. */
  module: ModuleKey;
  /** When set, only people who can see this branch. */
  branchId?: string | null;
};

// Type-only import above: settings-store loads the app's db pool, which stock.ts must not pull in.
const ALERTS_KEY: SettingKey = "alerts";
const WORKFLOW_KEY: SettingKey = "workflow";

/** Active, login-holding staff of the garage (minus the actor) with the garage-level facts the rules need. */
async function loadCandidates(tx: DbOrTx, garageId: string, actorId: string | null, branchId: string | null) {
  return tx
    .select({
      userId: staff.userId,
      roleKey: role.key,
      permissions: role.permissions,
      branchIds: sql<string[]>`coalesce((select array_agg(${staffBranch.branchId}::text) from ${staffBranch} where ${staffBranch.staffId} = ${staff.id}), '{}'::text[])`,
      planModules: sql<string[]>`coalesce((select array_agg(${planModule.moduleKey}) from ${planModule} inner join ${garageSubscription} on ${garageSubscription.planId} = ${planModule.planId} where ${garageSubscription.garageId} = ${garageId} and ${garageSubscription.status} in ('trialing', 'active', 'past_due')), '{}'::text[])`,
      overrides: sql<ModuleOverride[]>`coalesce((select json_agg(json_build_object('moduleKey', ${garageModuleOverride.moduleKey}, 'enabled', ${garageModuleOverride.enabled})) from ${garageModuleOverride} where ${garageModuleOverride.garageId} = ${garageId}), '[]'::json)`,
      products: sql<string[]>`coalesce((select array_agg(${garageProduct.productKey}) from ${garageProduct} where ${garageProduct.garageId} = ${garageId}), '{}'::text[])`,
      branchProducts: branchId
        ? sql<string[]>`coalesce((select array_agg(${branchProduct.productKey}) from ${branchProduct} where ${branchProduct.garageId} = ${garageId} and ${branchProduct.branchId} = ${branchId}), '{}'::text[])`
        : sql<string[]>`'{}'::text[]`,
      alerts: sql<unknown>`(select ${garageSetting.value} from ${garageSetting} where ${garageSetting.garageId} = ${garageId} and ${garageSetting.key} = ${ALERTS_KEY})`,
      workflow: sql<unknown>`(select ${garageSetting.value} from ${garageSetting} where ${garageSetting.garageId} = ${garageId} and ${garageSetting.key} = ${WORKFLOW_KEY})`,
    })
    .from(staff)
    .leftJoin(role, and(eq(role.id, staff.roleId), eq(role.garageId, garageId)))
    .where(
      and(
        eq(staff.garageId, garageId),
        eq(staff.status, "active"),
        isNull(staff.deletedAt),
        isNotNull(staff.userId),
        actorId ? ne(staff.userId, actorId) : undefined,
      ),
    );
}

/** Write one feed row per recipient. Returns how many were written. */
export async function notify(tx: DbOrTx, ctx: NotifyActor, input: NotifyInput): Promise<number> {
  const garageId = ctx.garage.id;
  const actorId = ctx.user?.id ?? null;
  const rows = await loadCandidates(tx, garageId, actorId, input.branchId ?? null);
  if (rows.length === 0) return 0;
  const first = rows[0]!;
  if (!pushEnabled(parseAlertSettings(first.alerts), input.event)) return 0;
  const userIds = selectRecipients(
    rows.map((r) => ({ userId: r.userId!, roleKey: r.roleKey, permissions: staffPermissions(r.permissions), branchIds: r.branchIds ?? [] })),
    { planModules: first.planModules ?? [], overrides: first.overrides ?? [], products: first.products ?? [], branchProducts: first.branchProducts ?? [], workflow: parseWorkflowSettings(first.workflow) },
    { module: input.module, branchId: input.branchId, actorId },
  );
  if (userIds.length === 0) return 0;
  await tx.insert(notification).values(
    userIds.map((userId) => ({
      garageId,
      userId,
      type: input.event,
      severity: input.severity ?? "info",
      title: input.title,
      body: input.body ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
    })),
  );
  return userIds.length;
}
