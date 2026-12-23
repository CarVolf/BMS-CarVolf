"use server";

import { revalidatePath } from "next/cache";
import { notify } from "../../notifications/notify";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../../../server/db";
import { part, supplier } from "@bms-carvolf/database/schema";
import { logActivity } from "../../../server/audit";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { StockError, adjustStock } from "../../../server/inventory/stock";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { formatQty } from "../../../lib/quantity";
import { partInNote, recordPartInSchema, type RecordPartInInput } from "./schemas";

/**
 * Record parts received without a purchase order (a walk-in purchase, a local shop's bill).
 * Each line adds stock at the active branch through the stock service (reason "purchase_receipt",
 * linked to the supplier when one is chosen), all in one transaction with one activity entry.
 */
export async function recordPartIn(input: RecordPartInInput): Promise<ActionResult<{ count: number }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  const parsed = recordPartInSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;

  const [sup] = v.supplierId
    ? await db.select({ id: supplier.id, name: supplier.name }).from(supplier).where(and(eq(supplier.id, v.supplierId), eq(supplier.garageId, g), isNull(supplier.deletedAt)))
    : [];
  if (v.supplierId && !sup) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { supplierId: ["This supplier no longer exists."] } };

  const ids = [...new Set(v.lines.map((l) => l.partId))];
  const parts = await db
    .select({ id: part.id, name: part.name, unit: part.unit })
    .from(part)
    .where(and(eq(part.garageId, g), inArray(part.id, ids), isNull(part.deletedAt)));
  const byId = new Map(parts.map((p) => [p.id, p]));
  const missing = v.lines.findIndex((l) => !byId.has(l.partId));
  if (missing >= 0) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { [`lines.${missing}.partId`]: ["This part no longer exists."] } };

  const note = partInNote(v);
  let reserved: number;
  try {
    reserved = await db.transaction(async (tx) => {
      // Job cards waiting on these parts, locked before the stock rows (sheet → stock order).
      const waiting = await lockSheetsWaitingFor(tx, g, ctx.branch.id, ids);
      for (const l of v.lines) {
        await adjustStock(
          tx,
          { garageId: g, branchId: ctx.branch.id, partId: l.partId, userId: ctx.user.id },
          { quantity: l.quantity, reason: "purchase_receipt", unitCost: l.unitCost, refType: sup ? "supplier" : undefined, refId: sup?.id, note },
        );
      }
      const filled = await fillWaitingSheets(tx, ctx, waiting, `Part In${v.billNo ? ` (bill ${v.billNo})` : ""}`);
      const first = byId.get(v.lines[0]!.partId)!;
      const what = v.lines.length === 1 ? `${formatQty(v.lines[0]!.quantity, first.unit)} ${first.name}` : `${v.lines.length} parts`;
      await logActivity(tx, ctx, {
        action: "create",
        entityType: "stock",
        entityId: ctx.branch.id,
        summary: `Recorded part in: ${what}${sup ? ` from ${sup.name}` : ""}${v.billNo ? ` (bill ${v.billNo})` : ""}`,
        after: { supplierId: sup?.id ?? null, billNo: v.billNo ?? null, lines: v.lines },
      });
      // One notification for the whole receipt, not one per line.
      await notify(tx, ctx, {
        event: "stock_updated",
        module: "inventory",
        branchId: ctx.branch.id,
        title: `Part in: ${what}`,
        body: [sup ? `From ${sup.name}` : null, v.billNo ? `Bill ${v.billNo}` : null, ctx.branch.name].filter(Boolean).join(" · "),
        entityType: v.lines.length === 1 ? "part" : "stock",
        entityId: v.lines.length === 1 ? v.lines[0]!.partId : ctx.branch.id,
      });
      return filled;
    });
  } catch (err) {
    if (err instanceof StockError) return { ok: false, message: err.message };
    throw err;
  }
  revalidatePath("/inventory/part-in");
  revalidatePath("/inventory/parts");
  const held = reserved ? ` ${reserved} pending job card ${reserved === 1 ? "line" : "lines"} now reserved.` : "";
  const message = v.lines.length === 1 ? "Part added to stock." : `${v.lines.length} parts added to stock.`;
  return { ok: true, data: { count: v.lines.length }, message: message + held };
}
