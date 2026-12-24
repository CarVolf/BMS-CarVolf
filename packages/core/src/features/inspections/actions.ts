"use server";

import { and, eq } from "drizzle-orm";
import { db } from "../../server/db";
import { inspection } from "@bms-carvolf/database/schema";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { StockError } from "../../server/inventory/stock";
import { can } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { JobError, returnWithoutRepair } from "../jobs/service";
import { WorkOrderError } from "../job-sheets/service";
import { rwrSchema, type RwrInput } from "../check-in/schemas";
import { completeInspection, InspectionError, saveInspectionDraft } from "./service";
import { saveInspectionSchema, type SaveInspectionInput } from "./schemas";

/*
 * Thin wrappers: assertCan first, Zod, then one transaction in the service (which also writes
 * the activity log and the visit timeline). Rule violations come back as a message.
 */

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const GONE = "This inspection no longer exists.";

function known(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError || err instanceof InspectionError || err instanceof JobError || err instanceof WorkOrderError || err instanceof StockError) {
    return { ok: false, message: err.message };
  }
  throw err;
}

export async function saveInspection(id: string, input: SaveInspectionInput): Promise<ActionResult> {
  try {
    const ctx = await assertCan("inspections", "edit");
    if (!isUuid(id)) return { ok: false, message: GONE };
    const parsed = saveInspectionSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted rows.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const r = await db.transaction((tx) => saveInspectionDraft(tx, ctx, id, parsed.data.items));
    return { ok: true, data: undefined, message: `${r.number} saved as a draft. ${r.checked} of ${r.total} checked.` };
  } catch (err) {
    return known(err);
  }
}

export async function finishInspection(id: string, input: SaveInspectionInput): Promise<ActionResult<{ workOrderId: string | null; estimateId: string | null }>> {
  try {
    const ctx = await assertCan("inspections", "edit");
    if (!isUuid(id)) return { ok: false, message: GONE };
    const parsed = saveInspectionSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted rows.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const r = await db.transaction((tx) => completeInspection(tx, ctx, id, parsed.data.items));
    const message = r.workOrder
      ? `${r.number} completed. Job card ${r.workOrder.number} opened${r.workOrder.pending ? `; ${r.workOrder.pending} ${r.workOrder.pending === 1 ? "part is" : "parts are"} short` : ""}.`
      : r.awaitingEstimate
        ? `${r.number} completed. Add its findings to estimate ${r.awaitingEstimate.label}; the job card opens when the customer approves.`
        : `${r.number} completed.${r.existingWorkOrder ? ` Job card ${r.existingWorkOrder.number} is unchanged.` : ""}`;
    return { ok: true, data: { workOrderId: r.workOrder?.id ?? r.existingWorkOrder?.id ?? null, estimateId: r.awaitingEstimate && can(ctx.access, "estimates", "view") ? r.awaitingEstimate.id : null }, message };
  } catch (err) {
    return known(err);
  }
}

/** Mark RWR from the checklist: the customer declined after the inspection. */
export async function markInspectionRwr(id: string, input: RwrInput): Promise<ActionResult> {
  try {
    const ctx = await assertCan("inspections", "edit");
    await assertCan("rwr", "create");
    if (!isUuid(id)) return { ok: false, message: GONE };
    const parsed = rwrSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
    const [row] = await db
      .select({ jobId: inspection.jobId, number: inspection.number, status: inspection.status })
      .from(inspection)
      .where(and(eq(inspection.id, id), eq(inspection.garageId, ctx.garage.id)));
    if (!row) return { ok: false, message: GONE };
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, row.jobId, { reason: parsed.data.reason, note: parsed.data.note ?? null }));
    return { ok: true, data: undefined, message: "Marked return without repair." };
  } catch (err) {
    return known(err);
  }
}
