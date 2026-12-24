"use server";

import { db } from "../../../server/db";
import { assertPlatform, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { addonSchema, planAccessSchema, planFormSchema, type AddonInput, type PlanAccessInput, type PlanInput } from "./schemas";
import { createPlan, deleteAddon, deletePlan, PlanAccessImpactError, PlanCycleImpactError, PlanError, saveAddon, savePlanAddons, savePlanModules, updatePlan } from "./service";

/*
 * Pricing, plan access and add-on edits are Super Admin only; Admins with the Plans area
 * can read every tab.
 */

const CHECK_FIELDS = "Check the highlighted fields.";

function handled(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  if (err instanceof PlanError) return { ok: false, message: err.message, ...(err.field ? { fieldErrors: { [err.field]: [err.message] } } : {}) };
  throw err;
}

export async function savePlanAction(id: string | null, input: PlanInput): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await assertPlatform("plans", { superAdmin: true });
    const parsed = planFormSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
    const { addonIds, moveGarages, ...v } = parsed.data;
    const saved = await db.transaction(async (tx) => {
      const moved = id ? (await updatePlan(tx, ctx, id, v, moveGarages)).moved : 0;
      const planId = id ?? (await createPlan(tx, ctx, v));
      if (addonIds) await savePlanAddons(tx, ctx, planId, addonIds);
      return { planId, moved };
    });
    return { ok: true, data: { id: saved.planId }, message: id ? `${v.name} saved.${saved.moved ? ` ${saved.moved} ${saved.moved === 1 ? "garage" : "garages"} moved to its new billing.` : ""}` : `${v.name} created. Choose its modules in Plan Access.` };
  } catch (err) {
    // One entry per garage that would move, for the confirmation.
    if (err instanceof PlanCycleImpactError) return { ok: false, message: err.message, fieldErrors: { moveGarages: err.garages } };
    return handled(err);
  }
}

export async function savePlanAccessAction(input: PlanAccessInput): Promise<ActionResult> {
  try {
    const ctx = await assertPlatform("plans", { superAdmin: true });
    const parsed = planAccessSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Choose the modules again." };
    const { planId, modules, acknowledge } = parsed.data;
    const r = await db.transaction((tx) => savePlanModules(tx, ctx, planId, modules, acknowledge));
    const n = r.added.length + r.removed.length;
    return { ok: true, data: undefined, message: n ? "Plan access saved. Signed-in staff see the change within a minute." : "No changes to save." };
  } catch (err) {
    if (err instanceof PlanAccessImpactError) return { ok: false, message: err.message, fieldErrors: { impact: [err.message] } };
    return handled(err);
  }
}

export async function saveAddonAction(id: string | null, input: AddonInput): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await assertPlatform("plans", { superAdmin: true });
    const parsed = addonSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
    const saved = await db.transaction((tx) => saveAddon(tx, ctx, id, parsed.data));
    return { ok: true, data: { id: saved }, message: id ? `${parsed.data.name} saved.` : `${parsed.data.name} added.` };
  } catch (err) {
    return handled(err);
  }
}

export async function deleteAddonAction(id: string): Promise<ActionResult> {
  try {
    const ctx = await assertPlatform("plans", { superAdmin: true });
    await db.transaction((tx) => deleteAddon(tx, ctx, id));
    return { ok: true, data: undefined, message: "Add-on deleted." };
  } catch (err) {
    return handled(err);
  }
}

export async function deletePlanAction(id: string): Promise<ActionResult> {
  try {
    const ctx = await assertPlatform("plans", { superAdmin: true });
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, message: "This plan no longer exists." };
    const r = await db.transaction((tx) => deletePlan(tx, ctx, id));
    return { ok: true, data: undefined, message: r.archived ? "Plan deleted. Garages' past subscriptions still show it." : "Plan deleted." };
  } catch (err) {
    return handled(err);
  }
}
