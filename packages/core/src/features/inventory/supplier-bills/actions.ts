"use server";

import type { Right } from "@bms-carvolf/config/modules";
import { can } from "@bms-carvolf/authorization/access";
import { db } from "../../../server/db";
import type { Tx } from "../../../server/db/types";
import { assertCan, ForbiddenError, type GarageContext } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import { unbilledFor } from "./queries";
import { reasonSchema, supplierBillSchema, supplierPaymentSchema, type SupplierBillInput, type SupplierPaymentFormInput } from "./schemas";
import { applyReturnCredit, cancelSupplierPayment, deleteDraftBill, postSupplierBill, recordSupplierPayment, removeReturnCredit, saveSupplierBill, SupplierBillError, voidSupplierBill } from "./service";
import type { Unbilled } from "./statement";

/*
 * Supplier Bills rights: create enters a draft; edit changes and posts one, pays, and uses return
 * credit; delete voids a bill, cancels a payment and deletes a draft.
 */

/** Checks the right and the ids, then runs one transaction; a broken rule comes back as its message. */
async function run<T>(right: Right, ids: string[], work: (tx: Tx, ctx: GarageContext) => Promise<T>, done: (r: T) => string): Promise<ActionResult<T>> {
  let ctx: GarageContext;
  try {
    ctx = await assertCan("supplier_bills", right);
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  if (!ids.every((id) => isUuid(id))) return GONE_RESULT;
  try {
    const r = await db.transaction((tx) => work(tx, ctx));
    return { ok: true, data: r, message: done(r) };
  } catch (err) {
    if (err instanceof SupplierBillError) return { ok: false, message: err.message };
    throw err;
  }
}

const reasonError = (reason: string) => reasonSchema.safeParse(reason).error?.issues[0]?.message;

export async function saveBillAction(id: string | null, input: SupplierBillInput): Promise<ActionResult<{ id: string; number: string | null }>> {
  const parsed = supplierBillSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { intent, lines, total, ...v } = parsed.data;
  return run(
    id ? "edit" : "create",
    id ? [id] : [],
    async (tx, ctx) => {
      if (intent === "post" && !can(ctx.access, "supplier_bills", "edit")) throw new SupplierBillError("You don't have permission to post bills. Save it as a draft.");
      const saved = await saveSupplierBill(tx, ctx, id, { ...v, total, lines: lines.map((l) => ({ ...l, unitCost: l.unitCost! })) });
      return { id: saved.id, number: intent === "post" ? (await postSupplierBill(tx, ctx, saved.id)).number : null };
    },
    (r) => (r.number ? `${r.number} posted.` : "Bill saved as a draft."),
  );
}

export async function postBillAction(id: string): Promise<ActionResult<{ number: string }>> {
  return run("edit", [id], (tx, ctx) => postSupplierBill(tx, ctx, id), (r) => `${r.number} posted.`);
}

export async function deleteBillAction(id: string): Promise<ActionResult<{ supplierBillNo: string }>> {
  return run("delete", [id], (tx, ctx) => deleteDraftBill(tx, ctx, id), (r) => `Draft of bill ${r.supplierBillNo} deleted.`);
}

export async function voidBillAction(id: string, reason: string): Promise<ActionResult<{ number: string }>> {
  const problem = reasonError(reason);
  if (problem) return { ok: false, message: problem };
  return run("delete", [id], (tx, ctx) => voidSupplierBill(tx, ctx, id, reason), (r) => `${r.number} voided.`);
}

export async function payBillsAction(input: SupplierPaymentFormInput): Promise<ActionResult<{ id: string; number: string }>> {
  const parsed = supplierPaymentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const allocations = v.allocations.filter((a) => a.amount > 0);
  return run(
    "edit",
    [],
    (tx, ctx) => recordSupplierPayment(tx, ctx, { ...v, allocations, amount: allocations.reduce((n, a) => n + a.amount, 0) }),
    (r) => `${r.number} recorded.`,
  );
}

export async function cancelPaymentAction(id: string, reason: string): Promise<ActionResult<{ number: string }>> {
  const problem = reasonError(reason);
  if (problem) return { ok: false, message: problem };
  return run("delete", [id], (tx, ctx) => cancelSupplierPayment(tx, ctx, id, reason), (r) => `${r.number} cancelled. Its bills are owed again.`);
}

export async function applyCreditAction(input: { returnId: string; billId: string; amount: number }): Promise<ActionResult<{ number: string }>> {
  return run("edit", [input.returnId, input.billId], (tx, ctx) => applyReturnCredit(tx, ctx, input), (r) => `Credit used on ${r.number}.`);
}

export async function removeCreditAction(input: { returnId: string; billId: string }): Promise<ActionResult<{ number: string }>> {
  return run("edit", [input.returnId, input.billId], (tx, ctx) => removeReturnCredit(tx, ctx, input), (r) => `Credit taken off ${r.number}.`);
}

/** For the bill form: what came from this supplier at this branch and isn't billed yet. */
export async function unbilledAction(supplierId: string, branchId: string, exceptBillId?: string): Promise<Unbilled[]> {
  let ctx: GarageContext;
  try {
    ctx = await assertCan("supplier_bills", "view");
  } catch (err) {
    if (err instanceof ForbiddenError) return [];
    throw err;
  }
  return unbilledFor(supplierId, branchId, exceptBillId && isUuid(exceptBillId) ? exceptBillId : undefined, ctx);
}
