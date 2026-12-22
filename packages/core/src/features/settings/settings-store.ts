import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../server/db";
import { cachedSettingValue } from "../../server/reference-cache";
import { garageModuleOverride, garageProduct, garageSetting, garageSubscription, planModule } from "@bms-carvolf/database/schema";
import { enabledModules, WORKFLOW_MODULES, type WorkflowModule } from "@bms-carvolf/authorization/access";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscription/rules";
import type { DbOrTx } from "../../server/db/types";
import { alertDefaults, documentDefaults } from "../platform/console-settings/store";
import {
  parseAlertSettings,
  parseDocumentSettings,
  parseInventorySettings,
  parseWorkflowSettings,
  type AlertSettings,
  type DocumentSettings,
  type InventorySettings,
  type WorkflowSettings,
} from "./settings-schemas";

/*
 * Read access to garage_setting rows for any phase (estimates read estimateValidityDays,
 * gate passes read gatePassOtpMinutes, notifications read alerts). Always returns a full,
 * typed object: missing rows and fields fall back to the defaults in settings-schemas.ts.
 */

// "departments" rows may still exist from before Settings → Roles; nothing reads them now.
export const SETTING_KEYS = { documents: "documents", alerts: "alerts", workflow: "workflow", attendance: "attendance", inventory: "inventory" } as const;
export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

/**
 * Without a transaction (page reads), documents and alerts come from the garage's cache
 * (src/server/reference-cache.ts). Every other key, and every key inside a transaction, is read
 * fresh: CarVolf's console also writes workflow and inventory, and it can't clear that cache.
 */
async function readSetting(garageId: string, key: Exclude<SettingKey, "attendance">, tx?: DbOrTx): Promise<unknown> {
  if (!tx && (key === "documents" || key === "alerts")) return (await cachedSettingValue(garageId, key)) ?? undefined;
  const [row] = await (tx ?? db)
    .select({ value: garageSetting.value })
    .from(garageSetting)
    .where(and(eq(garageSetting.garageId, garageId), eq(garageSetting.key, key)));
  return row?.value;
}

/** The garage's own saved terms; without them, the platform's (Console Settings → Document Terms). */
export async function getDocumentSettings(garageId: string, tx?: DbOrTx): Promise<DocumentSettings> {
  const own = await readSetting(garageId, SETTING_KEYS.documents, tx);
  return own === undefined ? documentDefaults(tx) : parseDocumentSettings(own);
}

/** The garage's own saved alerts; without them, the platform's (Console Settings → Default Alerts). */
export async function getAlertSettings(garageId: string, tx?: DbOrTx): Promise<AlertSettings> {
  const own = await readSetting(garageId, SETTING_KEYS.alerts, tx);
  return own === undefined ? alertDefaults(tx) : parseAlertSettings(own);
}

/** Optional service steps (Check-In, Inspections, QC) this garage has switched on. */
export async function getWorkflowSettings(garageId: string, tx?: DbOrTx): Promise<WorkflowSettings> {
  return parseWorkflowSettings(await readSetting(garageId, SETTING_KEYS.workflow, tx));
}

/** Whether this garage shows stock quantities or only In Stock / Out of Stock. Off unless saved on. */
export async function getInventorySettings(garageId: string, tx?: DbOrTx): Promise<InventorySettings> {
  return parseInventorySettings(await readSetting(garageId, SETTING_KEYS.inventory, tx));
}

/** Workflow steps the garage's plan (with platform overrides and product lines) includes, so it may switch them on. */
export async function workflowStepsInPlan(garageId: string, tx: DbOrTx = db): Promise<WorkflowModule[]> {
  const [plan, overrides, products] = await Promise.all([
    tx
      .select({ key: planModule.moduleKey })
      .from(garageSubscription)
      .innerJoin(planModule, eq(planModule.planId, garageSubscription.planId))
      .where(and(eq(garageSubscription.garageId, garageId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION_STATUSES]))),
    tx.select({ moduleKey: garageModuleOverride.moduleKey, enabled: garageModuleOverride.enabled }).from(garageModuleOverride).where(eq(garageModuleOverride.garageId, garageId)),
    tx.select({ key: garageProduct.productKey }).from(garageProduct).where(eq(garageProduct.garageId, garageId)),
  ]);
  const has = enabledModules({ planModules: plan.map((p) => p.key), overrides, products: products.map((p) => p.key) });
  return WORKFLOW_MODULES.filter((m) => has.includes(m));
}

/** Upsert inside the caller's transaction. */
export async function writeSetting(tx: DbOrTx, garageId: string, key: SettingKey, value: unknown, userId: string) {
  await tx
    .insert(garageSetting)
    .values({ garageId, key, value, updatedBy: userId })
    .onConflictDoUpdate({ target: [garageSetting.garageId, garageSetting.key], set: { value, updatedBy: userId, updatedAt: new Date() } });
}
