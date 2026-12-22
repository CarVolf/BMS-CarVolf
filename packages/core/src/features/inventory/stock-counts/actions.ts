"use server";

import { db } from "../../../server/db";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import type { Right } from "@bms-carvolf/config/modules";
import { enterCountSchema, sendBackSchema, startCountSchema, type EnterCountInput, type SendBackInput, type StartCountInput } from "./schemas";
import {
  approveStockCount,
  cancelStockCount,
  CountedByOtherError,
  enterCount,
  removeCountLine,
  sendBackStockCount,
  startStockCount,
  StockCountError,
  submitStockCount,
} from "./service";

/*
 * Thin wrappers: the right first, then Zod, then one transaction in the service. Counting,
 * submitting and cancelling need inventory edit; approving and sending back need inventory settings.
 */

async function guard(right: Right) {
  try {
    return { ctx: await assertCan("inventory", right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false as const, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof StockCountError) return { ok: false, message: err.message };
  throw err;
}

/** Start a count at the active branch. A garage that doesn't count stock yet gets its opening count. */
export async function startCountAction(input: StartCountInput): Promise<ActionResult<{ id: string }>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  const parsed = startCountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  try {
    const r = await db.transaction((tx) => startStockCount(tx, g.ctx, { branchId: g.ctx.branch.id, categories: v.scope === "all" ? [] : v.categories, note: v.note }));
    return { ok: true, data: { id: r.id }, message: `${r.number} started.` };
  } catch (err) {
    return known(err);
  }
}

export type EnteredCount = { counted: string; onHand: string; difference: string } | { other: { counted: string; by: string } };

/** Save one part's figure. `other`: someone else counted it meanwhile, and nothing was replaced. */
export async function enterCountAction(countId: string, input: EnterCountInput): Promise<ActionResult<EnteredCount>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(countId)) return GONE_RESULT;
  const parsed = enterCountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Enter a quantity." };
  const v = parsed.data;
  try {
    const r = await db.transaction((tx) => enterCount(tx, g.ctx, countId, v));
    return { ok: true, data: { counted: v.counted, ...r } };
  } catch (err) {
    if (err instanceof CountedByOtherError) return { ok: true, data: { other: { counted: err.counted, by: err.by } } };
    return known(err);
  }
}

/** Clear one part's figure, as if it hadn't been counted. */
export async function clearCountAction(countId: string, partId: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(countId) || !isUuid(partId)) return GONE_RESULT;
  try {
    await db.transaction((tx) => removeCountLine(tx, g.ctx, countId, partId));
    return { ok: true, data: undefined };
  } catch (err) {
    return known(err);
  }
}

export async function submitCountAction(countId: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(countId)) return GONE_RESULT;
  // An opening count is signed off by submitting it, so that takes the approver's right.
  const approver = await guard("settings");
  try {
    const r = await db.transaction((tx) => submitStockCount(tx, g.ctx, countId, !approver.error));
    return { ok: true, data: undefined, message: r.kind === "opening" ? `${r.number} submitted. CarVolf sets your stock from it when it turns on Track Inventory.` : `${r.number} submitted for approval.` };
  } catch (err) {
    return known(err);
  }
}

export async function cancelCountAction(countId: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(countId)) return GONE_RESULT;
  try {
    const r = await db.transaction((tx) => cancelStockCount(tx, g.ctx, countId));
    return { ok: true, data: undefined, message: `${r.number} cancelled. Stock is unchanged.` };
  } catch (err) {
    return known(err);
  }
}

export async function sendBackCountAction(countId: string, input: SendBackInput): Promise<ActionResult> {
  const g = await guard("settings");
  if (g.error) return g.error;
  if (!isUuid(countId)) return GONE_RESULT;
  const parsed = sendBackSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => sendBackStockCount(tx, g.ctx, countId, parsed.data.reason));
    return { ok: true, data: undefined, message: `${r.number} sent back for counting.` };
  } catch (err) {
    return known(err);
  }
}

export async function approveCountAction(countId: string): Promise<ActionResult> {
  const g = await guard("settings");
  if (g.error) return g.error;
  if (!isUuid(countId)) return GONE_RESULT;
  try {
    const r = await db.transaction((tx) => approveStockCount(tx, g.ctx, countId));
    const n = r.more + r.fewer;
    const cards = r.shortCards.length ? ` Waiting for parts again: ${r.shortCards.join(", ")}.` : "";
    return { ok: true, data: undefined, message: `${r.number} approved. ${n === 0 ? "Everything matched." : `${n} ${n === 1 ? "part" : "parts"} corrected.`}${cards}` };
  } catch (err) {
    return known(err);
  }
}
