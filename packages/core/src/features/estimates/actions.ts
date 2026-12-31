"use server";

import { emailAfterResponse } from "../../server/email/later";
import { emailEstimate, emailJobUpdate } from "../../server/email/customer";
import { db } from "../../server/db";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { StockError } from "../../server/inventory/stock";
import { can } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import type { Right } from "@bms-carvolf/config/modules";
import { eq } from "drizzle-orm";
import { customer } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { JobError } from "../jobs/service";
import { openVisit, planVisit } from "../jobs/open-visit";
import { OwnershipError } from "../vehicles/ownership";
import { createEstimateSchema, type CreateEstimateInput } from "./create-schema";
import { estimateOptionsFor, issuerGstinFor, type EstimateFormOptions } from "./queries";
import { WorkOrderError } from "../job-sheets/service";
import { estimateLabel, estimateSchema, formLines, isInterState, rejectSchema, type EstimateInput, type RejectInput } from "./schemas";
import { approveEstimate, createEstimate, EstimateError, rejectEstimate, sendEstimate, updateEstimate } from "./service";

/*
 * Thin wrappers: assertCan first, Zod, then one transaction in the service (which writes the
 * job timeline and activity log). Business rule violations come back as a message.
 */

async function guard(right: Right) {
  try {
    return { ctx: await assertCan("estimates", right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false as const, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof OwnershipError) return { ok: false, message: err.message, fieldErrors: { vehicleId: ["Pick the vehicle again."] } };
  if (err instanceof EstimateError || err instanceof JobError || err instanceof WorkOrderError || err instanceof StockError) return { ok: false, message: err.message };
  throw err;
}

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * Save the builder. New estimates need "create"; changes (including revisions) need "edit".
 * Pass `jobId` for a new estimate, `estimateId` to change an existing one.
 */
export async function saveEstimate(
  target: { jobId: string } | { estimateId: string },
  input: EstimateInput,
): Promise<ActionResult<{ id: string; number: string; revised: boolean }>> {
  const g = await guard("estimateId" in target ? "edit" : "create");
  if (g.error) return g.error;
  const id = "estimateId" in target ? target.estimateId : target.jobId;
  if (!isUuid(id)) return { ok: false, message: "estimateId" in target ? "This estimate no longer exists." : "This job no longer exists." };
  const parsed = estimateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const send = v.intent === "send";
  if (send && !can(g.ctx.access, "estimates", "edit")) return { ok: false, message: "You don't have permission to send estimates. Save it as a draft." };
  const draft = { lines: formLines(v), discountMode: v.discountMode, discountValue: v.discountValue, withGst: v.withGst, notes: v.notes ?? null };
  try {
    const r = await db.transaction((tx) => ("estimateId" in target ? updateEstimate(tx, g.ctx, id, draft, send) : createEstimate(tx, g.ctx, id, draft, send)));
    const label = estimateLabel(r.number, r.version);
    if (send) emailAfterResponse(() => emailEstimate(g.ctx.garage.id, r.id));
    return {
      ok: true,
      data: { id: r.id, number: label, revised: r.revised },
      message: send ? `${label} saved and sent. It's emailed to the customer if they have an email; print it for them otherwise.` : r.revised ? `Saved as ${label}, a new draft version.` : `${label} saved as a draft.`,
    };
  } catch (err) {
    return known(err);
  }
}

/** Services and parts for a new estimate at the active branch, filtered to the chosen vehicle. Changes nothing. */
export async function loadEstimateOptions(vehicleId: string): Promise<ActionResult<EstimateFormOptions>> {
  const g = await guard("create");
  if (g.error) return g.error;
  if (!isUuid(vehicleId)) return { ok: false, message: "Find the vehicle again." };
  return { ok: true, data: await estimateOptionsFor(g.ctx.garage.id, g.ctx.branch.id, vehicleId) };
}

/** Whether the summary shows IGST for the customer who will be billed. The save works it out again. */
export async function estimateIsInterState(customerId: string): Promise<ActionResult<boolean>> {
  const g = await guard("create");
  if (g.error) return g.error;
  if (!isUuid(customerId)) return { ok: true, data: false };
  const [[billed], issuer] = await Promise.all([
    db.select({ gstin: customer.gstin }).from(customer).where(liveInGarage(customer, g.ctx.garage.id, eq(customer.id, customerId))),
    issuerGstinFor(g.ctx.garage.id, g.ctx.branch.id),
  ]);
  return { ok: true, data: isInterState(billed?.gstin, issuer) };
}

type CreateEstimateResult = { id: string; number: string; jobNumber: string } | { openJob: { id: string; jobNumber: string } };

/**
 * Create Estimate from a vehicle, the way Create Job Card starts: opens the visit (Job ID) and
 * saves its first estimate in one transaction, so a refused estimate never leaves a visit behind.
 * The visit waits at Estimate; approval opens the job card.
 */
export async function createEstimateForVehicle(input: CreateEstimateInput): Promise<ActionResult<CreateEstimateResult>> {
  const g = await guard("create");
  if (g.error) return g.error;
  const ctx = g.ctx;
  const parsed = createEstimateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const send = v.intent === "send";
  if (send && !can(ctx.access, "estimates", "edit")) return { ok: false, message: "You don't have permission to send estimates. Save it as a draft." };
  try {
    const planned = await planVisit(ctx, v);
    if (!planned.ok) return planned;
    if ("openJob" in planned) return { ok: true, data: { openJob: planned.openJob } };
    const draft = { lines: formLines(v), discountMode: v.discountMode, discountValue: v.discountValue, withGst: v.withGst, notes: v.notes ?? null };
    const r = await db.transaction(async (tx) => {
      const visit = await openVisit(tx, ctx, planned.plan, v);
      const saved = await createEstimate(tx, ctx, visit.id, draft, send);
      return { id: saved.id, number: saved.number, jobNumber: visit.jobNumber, jobId: visit.id };
    });
    // The customer hears the vehicle is in, as from Check-In and Create Job Card, then the estimate if it was sent.
    emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "checked_in", { jobId: r.jobId }));
    if (send) emailAfterResponse(() => emailEstimate(ctx.garage.id, r.id));
    return {
      ok: true,
      data: { id: r.id, number: r.number, jobNumber: r.jobNumber },
      message: send ? `${r.number} saved and sent. It's emailed to the customer if they have an email; print it for them otherwise.` : `${r.number} saved as a draft.`,
    };
  } catch (err) {
    return known(err);
  }
}

export async function markEstimateSent(id: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This estimate no longer exists." };
  try {
    const r = await db.transaction((tx) => sendEstimate(tx, g.ctx, id));
    emailAfterResponse(() => emailEstimate(g.ctx.garage.id, id));
    return { ok: true, data: undefined, message: `${r.number} marked as sent. It's emailed to the customer if they have an email; print it for them otherwise.` };
  } catch (err) {
    return known(err);
  }
}

export async function approveCustomerEstimate(id: string): Promise<ActionResult<{ workOrderId: string; workOrderNumber: string }>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This estimate no longer exists." };
  try {
    const r = await db.transaction((tx) => approveEstimate(tx, g.ctx, id));
    const pending = r.workOrder.pending ? ` ${r.workOrder.pending} part${r.workOrder.pending === 1 ? " is" : "s are"} short and will be ordered.` : "";
    return {
      ok: true,
      data: { workOrderId: r.workOrder.id, workOrderNumber: r.workOrder.number },
      message: `${r.label} approved. Job card ${r.workOrder.number} ${r.workOrder.created ? "opened" : "updated"}.${pending}`,
    };
  } catch (err) {
    return known(err);
  }
}

export async function rejectCustomerEstimate(id: string, input: RejectInput): Promise<ActionResult<{ rwr: boolean }>> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This estimate no longer exists." };
  const parsed = rejectSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => rejectEstimate(tx, g.ctx, id, { reason: parsed.data.reason, note: parsed.data.note ?? null }));
    return {
      ok: true,
      data: { rwr: r.rwr },
      message: r.rwr ? `${r.label} rejected. The job is marked return without repair.` : `${r.label} rejected. Work continues on job card ${r.workOrderNumber}.`,
    };
  } catch (err) {
    return known(err);
  }
}
