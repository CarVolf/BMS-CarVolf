"use server";

import type { Right } from "@bms-carvolf/config/modules";
import { db } from "../../../server/db";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import { supplierReturnSchema, type SupplierReturnInput } from "./schemas";
import { cancelSupplierReturn, createSupplierReturn, SupplierReturnError } from "./service";

/* Returning needs inventory edit, like receiving; cancelling needs delete, like cancelling an order. */

async function guard(right: Right) {
  try {
    return { ctx: await assertCan("inventory", right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false as const, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof SupplierReturnError) return { ok: false, message: err.message };
  throw err;
}

export async function createReturnAction(input: SupplierReturnInput): Promise<ActionResult<{ id: string }>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  const parsed = supplierReturnSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => createSupplierReturn(tx, g.ctx, parsed.data));
    return { ok: true, data: { id: r.id }, message: `${r.number} recorded.` };
  } catch (err) {
    return known(err);
  }
}

export async function cancelReturnAction(id: string): Promise<ActionResult> {
  const g = await guard("delete");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE_RESULT;
  try {
    const r = await db.transaction((tx) => cancelSupplierReturn(tx, g.ctx, id));
    return { ok: true, data: undefined, message: `${r.number} cancelled.` };
  } catch (err) {
    return known(err);
  }
}
