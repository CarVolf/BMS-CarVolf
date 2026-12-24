"use server";

import { db } from "../../../server/db";
import { assertPlatform, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { FEATURE_KEYS, moduleDef } from "@bms-carvolf/config/modules";
import { applySchema, type ApplyInput } from "./schemas";
import { applyModuleState, FeatureError } from "./service";

function refused(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError || err instanceof FeatureError) return { ok: false, message: err.message };
  throw err;
}

/** Switch features for one garage (garageId) or every garage (null). */
export async function applyModuleStateAction(input: ApplyInput): Promise<ActionResult<{ garages: number; changes: number }>> {
  try {
    const ctx = await assertPlatform("features");
    const parsed = applySchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const v = parsed.data;
    // Feature switches (Services) are a Super Admin's; the rest is open to anyone with this area.
    const reserved = v.moduleKeys.find((k) => FEATURE_KEYS.includes(k));
    if (reserved && ctx.platform.role !== "super_admin") throw new ForbiddenError(`Only a Super Admin can turn ${moduleDef(reserved).label} on or off.`);
    const r = await db.transaction((tx) =>
      applyModuleState(tx, ctx, { garageIds: v.garageId ? [v.garageId] : "all", moduleKeys: v.moduleKeys, target: v.target, reason: v.target === "plan" ? null : (v.reason ?? null) }),
    );
    const what = v.moduleKeys.length === 1 ? moduleDef(v.moduleKeys[0]!).label : `${v.moduleKeys.length} features`;
    const where = v.garageId ? "" : ` for ${r.garages} ${r.garages === 1 ? "garage" : "garages"}`;
    const message = r.changes === 0 ? "Nothing to change: it's already that way." : v.target === "plan" ? `${what} follow${v.moduleKeys.length === 1 ? "s" : ""} the plan again${where}.` : `${what} turned ${v.target}${where}. Signed-in staff see it within a minute.`;
    return { ok: true, data: r, message };
  } catch (err) {
    return refused(err);
  }
}
