"use server";

import { db } from "../../../server/db";
import { limit, limitByIp, RATE_LIMITS, tooManyMessage } from "../../../server/rate-limit";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { FULL_HISTORY_PRICE, historyForSale } from "../../vehicles/history";
import { acceptedMethods, historyBuyerSchema, isPaymentToken, referenceSchema, type HistoryBuyerInput, type HistoryPaymentDetails, type ReferenceInput } from "./schemas";
import { insertPayment, NOT_ACCEPTING, PaymentError, receivingAccount, submitReference } from "./service";

/*
 * Public: no login. The payment page's random token is its key; the sticker's token only starts a
 * new payment, so scanning a car never opens a history someone else paid for.
 */

/** The payer enters the reference of the transfer they made. */
export async function submitPaymentReference(token: string, input: ReferenceInput): Promise<ActionResult> {
  if (!isPaymentToken(token)) return { ok: false, message: "This payment link is no longer valid." };
  const byIp = await limitByIp("payment-reference", RATE_LIMITS.paymentReferenceIp);
  if (!byIp.allowed) return { ok: false, message: tooManyMessage(byIp.retryAfter, "tries") };
  const parsed = referenceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const byLink = await limit(`payment-reference:token:${token}`, RATE_LIMITS.paymentReferenceToken);
  if (!byLink.allowed) return { ok: false, message: tooManyMessage(byLink.retryAfter, "tries") };
  try {
    await db.transaction((tx) => submitReference(tx, token, parsed.data));
  } catch (err) {
    if (err instanceof PaymentError) return { ok: false, message: err.message, ...(err.field ? { fieldErrors: { [err.field]: [err.message] } } : {}) };
    throw err;
  }
  return { ok: true, data: undefined, message: "Reference number sent." };
}

/** Service History page → Buy Full History. The price and the vehicle come from the server. */
export async function buyServiceHistory(qrToken: string, input: HistoryBuyerInput): Promise<ActionResult<{ token: string }>> {
  const byIp = await limitByIp("payment-create", RATE_LIMITS.paymentCreateIp);
  if (!byIp.allowed) return { ok: false, message: tooManyMessage(byIp.retryAfter, "tries") };
  const parsed = historyBuyerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  if (!acceptedMethods(await receivingAccount()).length) return { ok: false, message: NOT_ACCEPTING };
  const v = await historyForSale(qrToken);
  if (!v) return { ok: false, message: "This vehicle has no service history to buy." };
  const details: HistoryPaymentDetails = v;
  const made = await insertPayment(db, {
    purpose: "service_history",
    payerType: "customer",
    payerName: parsed.data.name,
    payerPhone: parsed.data.phone,
    description: `Full service history of ${v.registrationNo}`,
    amount: FULL_HISTORY_PRICE,
    details,
  });
  return { ok: true, data: { token: made.token } };
}
