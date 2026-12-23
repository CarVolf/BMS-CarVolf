"use server";

import { emailAfterResponse } from "../../server/email/later";
import { emailInvoice } from "../../server/email/customer";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../server/db";
import { invoice } from "@bms-carvolf/database/schema";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { StockError } from "../../server/inventory/stock";
import { limitAll, RATE_LIMITS, tooManyMessage } from "../../server/rate-limit";
import { can } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import type { ModuleKey, Right } from "@bms-carvolf/config/modules";
import { JobError } from "../jobs/service";
import { issueInvoice } from "../invoices/billing";
import { issueSchema, type IssueInput } from "../invoices/schemas";
import { InvoiceError } from "../invoices/service";
import { WorkOrderError } from "../job-sheets/service";
import { reopenReasonText, reopenSchema, rwrSchema, type ReopenInput, type RwrInput } from "../job-sheets/schemas";
import { DeliveryError, issueGatePass, reopenFromDelivery, returnWithoutRepairAtDelivery, setChecklistItem, verifyAtGate, type GateOutcome } from "./service";
import { gatePassSchema, MANUAL_CHECK_KEYS, otpSchema, type GatePassFormInput, type ManualCheckKey, type OtpInput } from "./schemas";

/*
 * Thin wrappers: assertCan first, Zod, then one transaction in ./service.ts (which writes
 * job_event and activity_log). Rule violations come back as a message. The gate pass OTP is
 * returned once, by issueGatePassAction, to the desk user who issued the pass (delivery.create),
 * to hand to the receiver. Nothing is sent to the receiver's phone, and no other action or page
 * ever returns the code: the database keeps only its hash.
 */

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const GONE: ActionResult<never> = { ok: false, message: "This delivery no longer exists." };
const DENIED: ActionResult<never> = { ok: false, message: "You don't have permission to do that." };

async function guard(module: ModuleKey, right: Right): Promise<{ ctx: GarageContext; error?: never } | { ctx?: never; error: ActionResult<never> }> {
  try {
    return { ctx: await assertCan(module, right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof DeliveryError || err instanceof JobError || err instanceof InvoiceError || err instanceof WorkOrderError || err instanceof StockError) {
    return { ok: false, message: err.message };
  }
  throw err;
}

export async function toggleHandoverCheck(jobId: string, key: string, value: boolean): Promise<ActionResult> {
  const g = await guard("delivery", "edit");
  if (g.error) return g.error;
  if (!isUuid(jobId)) return GONE;
  if (!(MANUAL_CHECK_KEYS as readonly string[]).includes(key)) return { ok: false, message: "That isn't a handover check." };
  try {
    const r = await db.transaction((tx) => setChecklistItem(tx, g.ctx, jobId, key as ManualCheckKey, !!value));
    return { ok: true, data: undefined, message: `${r.label}: ${r.value ? "done" : "not done"}.` };
  } catch (err) {
    return known(err);
  }
}

/** Select All on the handover checklist: ticks (or clears) every manual check in one transaction. */
export async function setAllHandoverChecks(jobId: string, value: boolean): Promise<ActionResult> {
  const g = await guard("delivery", "edit");
  if (g.error) return g.error;
  if (!isUuid(jobId)) return GONE;
  try {
    await db.transaction(async (tx) => {
      for (const key of MANUAL_CHECK_KEYS) await setChecklistItem(tx, g.ctx, jobId, key, !!value);
    });
    return { ok: true, data: undefined, message: value ? "Delivery checklist done." : "Delivery checklist cleared." };
  } catch (err) {
    return known(err);
  }
}

export type IssueGatePassResult = { number: string; otp: string; otpExpiresAt: Date };

export async function issueGatePassAction(jobId: string, input: GatePassFormInput): Promise<ActionResult<IssueGatePassResult>> {
  const g = await guard("delivery", "create");
  if (g.error) return g.error;
  if (!isUuid(jobId)) return GONE;
  const parsed = gatePassSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const gp = await db.transaction((tx) => issueGatePass(tx, g.ctx, jobId, parsed.data));
    return {
      ok: true,
      data: { number: gp.number, otp: gp.otp, otpExpiresAt: gp.otpExpiresAt },
      message: `${gp.number} issued. Give the receiver the OTP on screen.`,
    };
  } catch (err) {
    return known(err);
  }
}

async function runVerify(input: { token: string } | { gatePassId: string; otp: string }): Promise<ActionResult<GateOutcome>> {
  const g = await guard("delivery", "edit");
  if (g.error) return g.error;
  // On top of the 5-wrong-OTPs lock per pass: per gate user, and per pass across users.
  const limited = await limitAll([
    { key: `app:gate-verify:user:${g.ctx.user.id}`, rule: RATE_LIMITS.gateVerifyUser },
    ...("gatePassId" in input ? [{ key: `app:gate-verify:pass:${input.gatePassId}`, rule: RATE_LIMITS.gateVerifyPass }] : []),
  ]);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter) };
  try {
    const outcome = await db.transaction((tx) => verifyAtGate(tx, g.ctx, input));
    return { ok: true, data: outcome };
  } catch (err) {
    return known(err);
  }
}

export async function verifyOtpAction(gatePassId: string, input: OtpInput): Promise<ActionResult<GateOutcome>> {
  if (!isUuid(gatePassId)) return { ok: false, message: "Gate pass not found." };
  const parsed = otpSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Enter the 6-digit OTP.", fieldErrors: fieldErrorsFrom(parsed.error) };
  return runVerify({ gatePassId, otp: parsed.data.otp });
}

export async function verifyScanAction(token: string): Promise<ActionResult<GateOutcome>> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: true, data: { released: false, reason: "not_found", message: "This QR code doesn't match a gate pass at this garage." } };
  return runVerify({ token });
}

/** Issue the job's draft invoice from the delivery screen (Invoices edit right). */
export async function issueInvoiceFromDelivery(jobId: string, input: IssueInput = { dueDate: "" }): Promise<ActionResult<{ number: string }>> {
  const g = await guard("invoices", "edit");
  if (g.error) return g.error;
  if (!can(g.ctx.access, "delivery", "view")) return DENIED;
  if (!isUuid(jobId)) return GONE;
  const parsed = issueSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction(async (tx) => {
      const [draft] = await tx
        .select({ id: invoice.id })
        .from(invoice)
        .where(and(eq(invoice.garageId, g.ctx.garage.id), eq(invoice.jobId, jobId), eq(invoice.status, "draft")))
        // Two payers can each have one: the customer's first, as the screen shows it.
        .orderBy(asc(invoice.payer))
        .limit(1);
      if (!draft) throw new DeliveryError("There's no draft invoice for this visit. It's created when QC passes.");
      return { ...(await issueInvoice(tx, g.ctx, draft.id, { dueDate: parsed.data.dueDate || null })), id: draft.id };
    });
    emailAfterResponse(() => emailInvoice(g.ctx.garage.id, r.id));
    return { ok: true, data: { number: r.number }, message: `Invoice ${r.number} issued.` };
  } catch (err) {
    return known(err);
  }
}

export async function returnWithoutRepairFromDelivery(jobId: string, input: RwrInput): Promise<ActionResult> {
  const g = await guard("rwr", "create");
  if (g.error) return g.error;
  if (!can(g.ctx.access, "delivery", "view")) return DENIED;
  if (!isUuid(jobId)) return GONE;
  const parsed = rwrSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose a reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => returnWithoutRepairAtDelivery(tx, g.ctx, jobId, { reason: parsed.data.reason, note: parsed.data.note }));
    return { ok: true, data: undefined, message: `${r.jobNumber} marked RWR${r.revoked.length ? `; ${r.revoked.join(", ")} cancelled` : ""}.` };
  } catch (err) {
    return known(err);
  }
}

export async function reopenFromDeliveryAction(jobId: string, input: ReopenInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "settings");
  if (g.error) return g.error;
  if (!can(g.ctx.access, "delivery", "view")) return DENIED;
  if (!isUuid(jobId)) return GONE;
  const parsed = reopenSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose a reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const reason = reopenReasonText(parsed.data);
  try {
    const r = await db.transaction((tx) => reopenFromDelivery(tx, g.ctx, jobId, reason));
    return { ok: true, data: undefined, message: `${r.number} reopened; the vehicle is back in service.` };
  } catch (err) {
    return known(err);
  }
}
