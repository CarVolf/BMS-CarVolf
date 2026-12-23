"use server";

import type { Right } from "@bms-carvolf/config/modules";
import { db } from "../../../server/db";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import { settleSchema, transferSchema, type SettleInput, type TransferInput } from "./schemas";
import { cancelTransfer, saveTransfer, sendTransfer, settleTransfer, TransferError } from "./service";

/* Everything here needs inventory edit; which branch may do what is checked in the service. */

async function guard(right: Right) {
  try {
    return { ctx: await assertCan("inventory", right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false as const, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof TransferError) return { ok: false, message: err.message };
  throw err;
}

/** Save a draft, new or existing, and send it in the same step when asked: both happen or neither. */
export async function saveTransferAction(id: string | null, input: TransferInput): Promise<ActionResult<{ id: string }>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (id && !isUuid(id)) return GONE_RESULT;
  const parsed = transferSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { intent, ...v } = parsed.data;
  try {
    const t = await db.transaction(async (tx) => {
      const saved = await saveTransfer(tx, g.ctx, id, v);
      if (intent === "send") await sendTransfer(tx, g.ctx, saved.id);
      return saved;
    });
    return { ok: true, data: { id: t.id }, message: intent === "send" ? `${t.number} sent.` : `${t.number} saved as a draft.` };
  } catch (err) {
    return known(err);
  }
}

export async function sendTransferAction(id: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE_RESULT;
  try {
    const t = await db.transaction((tx) => sendTransfer(tx, g.ctx, id));
    return { ok: true, data: undefined, message: `${t.number} sent.` };
  } catch (err) {
    return known(err);
  }
}

export async function settleTransferAction(id: string, input: SettleInput): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE_RESULT;
  const parsed = settleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const t = await db.transaction((tx) => settleTransfer(tx, g.ctx, id, parsed.data));
    return { ok: true, data: undefined, message: t.left ? `Saved. ${t.left} ${t.left === 1 ? "part is" : "parts are"} still on the way on ${t.number}.` : `${t.number} is complete.` };
  } catch (err) {
    return known(err);
  }
}

export async function cancelTransferAction(id: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE_RESULT;
  try {
    const t = await db.transaction((tx) => cancelTransfer(tx, g.ctx, id));
    return { ok: true, data: undefined, message: `${t.number} cancelled.` };
  } catch (err) {
    return known(err);
  }
}
