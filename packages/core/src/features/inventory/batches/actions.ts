"use server";

import { and, eq, isNull } from "drizzle-orm";
import { part } from "@bms-carvolf/database/schema";
import { db } from "../../../server/db";
import { logActivity } from "../../../server/audit";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { assignBatches, StockError } from "../../../server/inventory/stock";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import { batchLabel, setBatchesSchema, type SetBatchesInput } from "./schemas";

/** Say which batches a part's stock at the active branch is made of. The stock itself doesn't change. */
export async function setBatchesAction(partId: string, input: SetBatchesInput): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  if (!isUuid(partId)) return GONE_RESULT;
  const parsed = setBatchesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const lines = parsed.data.lines.map((l) => ({ batchNo: l.batchNo ?? null, expiresOn: l.expiresOn ?? null, quantity: l.quantity }));
  const g = ctx.garage.id;
  try {
    await db.transaction(async (tx) => {
      const [p] = await tx.select({ name: part.name }).from(part).where(and(eq(part.id, partId), eq(part.garageId, g), isNull(part.deletedAt)));
      if (!p) throw new StockError("This part no longer exists.");
      const before = await assignBatches(tx, { garageId: g, branchId: ctx.branch.id, partId, userId: ctx.user.id }, lines);
      await logActivity(tx, ctx, {
        action: "update",
        entityType: "part",
        entityId: partId,
        summary: `Set the batches of ${p.name} at ${ctx.branch.name}: ${lines.map((l) => `${batchLabel(l)} × ${l.quantity}`).join(", ")}`,
        before: { batches: before },
        after: { batches: lines },
      });
    });
    return { ok: true, data: undefined, message: "Batches saved." };
  } catch (err) {
    if (err instanceof StockError) return { ok: false, message: err.message };
    throw err;
  }
}
