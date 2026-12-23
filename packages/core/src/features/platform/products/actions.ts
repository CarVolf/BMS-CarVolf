"use server";

import { db } from "../../../server/db";
import { updateGarageTags } from "../../../server/cache-tags";
import { assertPlatform, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { productDef } from "@bms-carvolf/config/products";
import { setProductLineSchema, type SetProductLineInput } from "./schemas";
import { ProductLineError, setProductLine } from "./service";

/** Switch one product line on or off for one garage. Super Admin only. */
export async function setProductLineAction(input: SetProductLineInput): Promise<ActionResult<{ changed: boolean }>> {
  try {
    const ctx = await assertPlatform("garages", { superAdmin: true });
    const parsed = setProductLineSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const v = parsed.data;
    const r = await db.transaction((tx) => setProductLine(tx, ctx, v));
    // A line can bring its own role. The console's own deployment can't clear the garage app's cache: there it shows within ten minutes.
    if (r.changed) updateGarageTags(v.garageId, "roles");
    const label = productDef(v.productKey).label;
    return {
      ok: true,
      data: { changed: r.changed },
      message: r.changed ? `${label} switched ${v.enabled ? "on" : "off"} for ${r.garageName}. Signed-in staff see it within a minute.` : "Nothing to change: it's already that way.",
    };
  } catch (err) {
    if (err instanceof ForbiddenError || err instanceof ProductLineError) return { ok: false, message: err.message };
    throw err;
  }
}
