"use server";

import { db } from "../../../server/db";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { PurchaseOrderError } from "../purchase-orders/service";
import { reorderSchema, type ReorderInput } from "./schemas";
import { draftReorders } from "./service";

/** Draft one purchase order per supplier from the reorder list, delivered to the active branch. */
export async function draftReordersAction(input: ReorderInput): Promise<ActionResult<{ id: string; number: string }[]>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "create");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  const parsed = reorderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const made = await db.transaction((tx) => draftReorders(tx, ctx, ctx.branch.id, parsed.data.lines));
    return { ok: true, data: made, message: made.length === 1 ? `${made[0]!.number} saved as a draft.` : `${made.length} draft orders created: ${made.map((m) => m.number).join(", ")}.` };
  } catch (err) {
    if (err instanceof PurchaseOrderError) return { ok: false, message: err.message };
    throw err;
  }
}
