"use server";

import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../../server/db";
import type { Tx } from "../../../server/db/types";
import { garage } from "@bms-carvolf/database/schema";
import { assertPlatform, ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { GONE_RESULT, isUuid } from "../../../lib/validation";
import { garageAppUrl } from "../../../env";
import { formatINR } from "@bms-carvolf/utils/format";
import { writeConsoleSetting } from "../console-settings/store";
import {
  acceptedMethods,
  maskReceivingAccount,
  paymentRequestSchema,
  RECEIVING_ACCOUNT_KEY,
  receivingAccountSchema,
  rejectPaymentSchema,
  type PaymentRequestInput,
  type ReceivingAccountInput,
  type RejectPaymentInput,
} from "./schemas";
import { cancelPayment, confirmPayment, insertPayment, PaymentError, receivingAccount, rejectPayment } from "./service";

/* Payments to CarVolf, console side. Every action is for Super Admins only. */

const CHECK = "Check the highlighted fields.";

async function superAdmin(): Promise<PlatformContext | ActionResult<never>> {
  try {
    return await assertPlatform(undefined, { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
}
const refused = (v: PlatformContext | ActionResult<never>): v is ActionResult<never> => "ok" in v;

/** Settings → Receiving Account. Clearing every field stops payments. */
export async function saveReceivingAccount(input: ReceivingAccountInput): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = receivingAccountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  const next = parsed.data;
  await db.transaction(async (tx) => {
    const before = await receivingAccount(tx);
    await writeConsoleSetting(tx, RECEIVING_ACCOUNT_KEY, next, ctx.user.id);
    await logPlatformActivity(tx, ctx, null, {
      action: "update",
      entityType: "platform_setting",
      entityId: RECEIVING_ACCOUNT_KEY,
      summary: "Updated the receiving account",
      before: maskReceivingAccount(before),
      after: maskReceivingAccount(next),
    });
  });
  return { ok: true, data: undefined, message: acceptedMethods(next).length ? "Receiving account saved." : "Receiving account cleared. Nobody can pay until you add one." };
}

/** Payments → Request Payment: a link for a garage, a customer or anyone else. */
export async function requestPayment(input: PaymentRequestInput): Promise<ActionResult<{ url: string; code: string }>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = paymentRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  if (!acceptedMethods(await receivingAccount()).length) return { ok: false, message: "Add a receiving account in Settings first." };
  const made = await db.transaction(async (tx) => {
    let payerName = v.payerName;
    let garageId: string | null = null;
    if (v.payerType === "garage") {
      const [g] = await tx.select({ id: garage.id, name: garage.name }).from(garage).where(and(eq(garage.id, v.garageId!), isNull(garage.deletedAt)));
      if (!g) return null;
      garageId = g.id;
      payerName = g.name;
    }
    const row = await insertPayment(tx, {
      purpose: "other",
      payerType: v.payerType,
      garageId,
      payerName: payerName!,
      payerPhone: v.payerPhone ?? null,
      description: v.description,
      amount: v.amount,
      createdBy: ctx.user.id,
    });
    await logPlatformActivity(tx, ctx, garageId, {
      action: "create",
      entityType: "platform_payment",
      entityId: row.id,
      summary: `Requested ${formatINR(v.amount / 100)} for ${v.description} (${row.code})`,
      after: { payerType: v.payerType, amount: v.amount, description: v.description },
    });
    return row;
  });
  if (!made) return { ok: false, message: CHECK, fieldErrors: { garageId: ["This garage no longer exists."] } };
  return { ok: true, data: { url: new URL(`/pay/${made.token}`, garageAppUrl()).toString(), code: made.code }, message: "Payment link created." };
}

async function change(id: string, run: (tx: Tx, ctx: PlatformContext) => Promise<unknown>, message: string): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  if (!isUuid(id)) return GONE_RESULT;
  try {
    await db.transaction((tx) => run(tx, ctx));
  } catch (err) {
    if (err instanceof PaymentError) return { ok: false, message: err.message };
    // Two payments with one reference confirmed at the same moment: the unique index lets one through.
    const e = err as { code?: string; cause?: { code?: string } };
    if (e?.code === "23505" || e?.cause?.code === "23505") return { ok: false, message: "This reference number already confirmed another payment. Refresh the page." };
    throw err;
  }
  return { ok: true, data: undefined, message };
}

export async function confirmPaymentAction(id: string): Promise<ActionResult> {
  return change(id, (tx, ctx) => confirmPayment(tx, ctx, id), "Payment confirmed.");
}

export async function rejectPaymentAction(id: string, input: RejectPaymentInput): Promise<ActionResult> {
  const parsed = rejectPaymentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  return change(id, (tx, ctx) => rejectPayment(tx, ctx, id, parsed.data.note), "Payment rejected. The payer sees the reason on their link.");
}

export async function cancelPaymentAction(id: string): Promise<ActionResult> {
  return change(id, (tx, ctx) => cancelPayment(tx, ctx, id), "Payment link cancelled.");
}
