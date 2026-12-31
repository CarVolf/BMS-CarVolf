"use server";

import { emailAfterResponse } from "../../server/email/later";
import { emailJobUpdate } from "../../server/email/customer";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../../server/db";
import { customer, garageService, part, staff, vehicle } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { StockError } from "../../server/inventory/stock";
import { can, hasFeature } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { IMAGE_TYPES, imageProblem, UPLOAD_MAX_BYTES } from "../../lib/images";
import { deletePublicImage, ImageContentError, putPublicImage, StorageNotConfiguredError, ImageTooLargeError } from "../../server/storage";
import type { ModuleKey, Right } from "@bms-carvolf/config/modules";
import { addJobEvent, checkInVehicle, findOpenJob, JobError, lockJob, setJobStage, type CheckInInput } from "../jobs/service";
import { lockVehicleOwner, OwnershipError, transferOwnership } from "../vehicles/ownership";
import { formLines, priceEstimate, resolveDiscount, subtotalOf } from "../estimates/schemas";
import { createServiceOrderSchema, type CreateServiceOrderInput, type CreateServiceOrderValues, type Party } from "./create-schema";
import { isOwnService } from "../services/scope";
import { CAR_SIZE_LABELS, isCarSize } from "../services/car-size";
import { PHASE_LABELS, photoTitle } from "./photos";
import { PurchaseOrderError } from "../inventory/purchase-orders/service";
import { createWorkOrder, WorkOrderError, type PricedLineDraft } from "./service";
import {
  addInspectionPoint,
  setVehicleCarSize,
  addRecommendation,
  addSheetLine,
  addRequestedService,
  assignWorkOrder,
  completeAwaitingQc,
  completeWork,
  forceCompleteWork,
  deleteInspectionPoint,
  deleteRecommendation,
  pauseWorkOrder,
  raisePurchaseOrderForShortages,
  removeSheetLine,
  reopenWorkOrder,
  resumeWorkOrder,
  returnSheetWithoutRepair,
  setTaskStatus,
  startWorkOrder,
  updateInstructions,
  type TaskStatus,
} from "./workflow";
import {
  addLineSchema,
  assignSchema,
  indiaDateTime,
  inspectionPointSchema,
  conditionPhotoSchema,
  instructionsSchema,
  reasonSchema,
  reopenReasonText,
  reopenSchema,
  recommendationSchema,
  rwrSchema,
  TASK_STATUSES,
  type AddLineInput,
  type AssignInput,
  type ReasonInput,
  type ReopenInput,
  type RecommendationFormInput,
  type RwrInput,
} from "./schemas";

/*
 * Thin wrappers: assertCan first, Zod, then one transaction in the workflow service (which
 * writes job_event and activity_log). Rule violations come back as a message.
 */

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const GONE: ActionResult<never> = { ok: false, message: "This job card no longer exists." };

async function guard(module: ModuleKey, right: Right): Promise<{ ctx: GarageContext; error?: never } | { ctx?: never; error: ActionResult<never> }> {
  try {
    return { ctx: await assertCan(module, right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof OwnershipError) return { ok: false, message: err.message, fieldErrors: { vehicleId: ["Pick the vehicle again."] } };
  if (err instanceof WorkOrderError || err instanceof JobError || err instanceof StockError || err instanceof PurchaseOrderError) return { ok: false, message: err.message };
  throw err;
}

async function run<T>(module: ModuleKey, right: Right, id: string, work: (ctx: GarageContext) => Promise<T>, message: (r: T) => string): Promise<ActionResult> {
  const g = await guard(module, right);
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  try {
    const r = await work(g.ctx);
    return { ok: true, data: undefined, message: message(r) };
  } catch (err) {
    return known(err);
  }
}

const OWNER_CHANGED = {
  ok: false as const,
  message: "This vehicle's owner was changed while you were working. Pick the vehicle again.",
  fieldErrors: { vehicleId: ["Pick the vehicle again."] },
};

type ResolvedParty = { ok: true; customerId: string; broughtBy: CheckInInput["broughtBy"] } | { ok: false; message: string; fieldErrors?: Record<string, string[]> };

/**
 * Who is billed for this visit and who brought the vehicle, from the step 2 and 3 choices.
 * The owner always comes from the vehicle row; the client only names the other person.
 */
async function resolveParty(garageId: string, ownerId: string, v: CreateServiceOrderValues & { party: Party }): Promise<ResolvedParty> {
  const picked = v.partyCustomerId
    ? (
        await db
          .select({ id: customer.id, name: customer.name, phone: customer.phone })
          .from(customer)
          .where(liveInGarage(customer, garageId, eq(customer.id, v.partyCustomerId)))
      )[0]
    : undefined;
  if (v.partyCustomerId && !picked) return { ok: false, message: "That customer is no longer available. Search again.", fieldErrors: { partyCustomerId: ["Search for the customer again."] } };

  if (v.party === "same_owner") {
    if (picked && picked.id !== ownerId) {
      return { ok: false, message: `${picked.name} isn't the owner of this vehicle. Choose New Owner or Brought By.`, fieldErrors: { party: ["Choose how this customer is related to the vehicle."] } };
    }
    return { ok: true, customerId: ownerId, broughtBy: null };
  }
  if (v.party === "new_owner") {
    if (!picked) return { ok: false, message: "Choose the new owner.", fieldErrors: { partyCustomerId: ["Choose the new owner."] } };
    if (picked.id === ownerId) return { ok: false, message: `${picked.name} already owns this vehicle. Choose Same Owner.`, fieldErrors: { party: ["Choose Same Owner."] } };
    return { ok: true, customerId: picked.id, broughtBy: null };
  }
  // Brought by: the owner stays the owner and is billed. A linked profile supplies the name and mobile.
  if (picked?.id === ownerId) return { ok: false, message: `${picked.name} is the owner. Choose Same Owner, or enter the person who brought the vehicle.`, fieldErrors: { party: ["Choose Same Owner."] } };
  const name = picked?.name ?? v.broughtByName;
  if (!name || !v.broughtByRelation) return { ok: false, message: "Enter who brought the vehicle.", fieldErrors: { broughtByName: ["Enter who brought the vehicle."] } };
  return {
    ok: true,
    customerId: ownerId,
    broughtBy: {
      customerId: picked?.id ?? null,
      name,
      phone: picked?.phone ?? v.broughtByPhone ?? null,
      relation: v.broughtByRelation,
      authorized: v.broughtByAuthorized ?? null,
    },
  };
}

type CreateServiceOrderResult = { id: string; number: string; jobNumber: string } | { openJob: { jobNumber: string } };

/**
 * Create Job Card (one page): opens the visit (Job ID) and its Job Card with its
 * services, parts and charges in one transaction. The owner comes from the vehicle record.
 * Lines are priced like an estimate (document discount spread over the lines; 0% without GST)
 * and parts reserve stock through createWorkOrder.
 */
export async function createServiceOrder(input: CreateServiceOrderInput): Promise<ActionResult<CreateServiceOrderResult>> {
  const g = await guard("job_sheets", "create");
  if (g.error) return g.error;
  const ctx = g.ctx;
  const parsed = createServiceOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  if (v.services.length && !hasFeature(ctx.access, "job_services")) return { ok: false, message: "Services aren't turned on for job cards in this garage. Add the work as labour instead." };
  const party = v.party ?? "same_owner";
  if (party === "new_owner") {
    // Moving ownership is a vehicle edit, whoever does it and from wherever.
    const owner = await guard("vehicles", "edit");
    if (owner.error) return { ok: false, message: "You can't change a vehicle's owner. Ask an Admin, or record who brought it instead." };
  }
  try {
    const [veh] = await db
      .select({ id: vehicle.id, customerId: vehicle.customerId, registrationNo: vehicle.registrationNo })
      .from(vehicle)
      .where(liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, v.vehicleId)));
    if (!veh) return { ok: false, message: "This vehicle is no longer in your garage. Search again.", fieldErrors: { vehicleId: ["Find the vehicle again."] } };
    if (v.expectedOwnerId && v.expectedOwnerId !== veh.customerId) return OWNER_CHANGED;
    const resolved = await resolveParty(ctx.garage.id, veh.customerId, { ...v, party });
    if (!resolved.ok) return resolved;
    if (v.engineerStaffId) {
      const [eng] = await db
        .select({ id: staff.id })
        .from(staff)
        .where(and(eq(staff.id, v.engineerStaffId), eq(staff.garageId, ctx.garage.id), eq(staff.status, "active"), isNull(staff.deletedAt)));
      if (!eng) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { engineerStaffId: ["Choose an engineer from the list."] } };
    }
    if (!v.allowSecondOpenJob) {
      // Friendly warning before the transaction; checkInVehicle re-checks under a lock.
      const open = await db.transaction((tx) => findOpenJob(tx, ctx.garage.id, veh.id));
      if (open) return { ok: true, data: { openJob: { jobNumber: open.jobNumber } } };
    }
    const r = await db.transaction(async (tx) => {
      // Lock the vehicle and confirm the owner is still the one the advisor saw, then move it if sold.
      if (party === "new_owner") {
        await transferOwnership(tx, ctx, { vehicleId: veh.id, customerId: resolved.customerId, expectedOwnerId: veh.customerId });
      } else {
        const now = await lockVehicleOwner(tx, ctx.garage.id, veh.id);
        if (!now || now.customerId !== veh.customerId) throw new OwnershipError(OWNER_CHANGED.message);
      }
      const visit = await checkInVehicle(tx, ctx, {
        branchId: ctx.branch.id,
        customerId: resolved.customerId,
        broughtBy: resolved.broughtBy,
        vehicleId: veh.id,
        source: v.source,
        productKey: v.productKey,
        complaint: v.complaint,
        odometerIn: v.odometerIn,
        advisorStaffId: v.advisorStaffId ?? null,
        allowSecondOpenJob: v.allowSecondOpenJob,
      });
      const lines = formLines(v);
      const discount = resolveDiscount(subtotalOf(lines), v.discountMode, v.discountValue);
      const priced = priceEstimate(lines, { discount, withGst: v.withGst, interState: false });
      const wo = await createWorkOrder(tx, ctx, {
        jobId: visit.id,
        source: "manual",
        instructions: [v.complaint, v.notes].filter(Boolean).join("\n\n"),
        engineerStaffId: v.engineerStaffId ?? null,
        expectedDeliveryAt: v.expectedDate ? indiaDateTime(v.expectedDate) : null,
        // Service Request points become tasks in createWorkOrder; services add theirs. Labour is a charge, not a task.
        tasks: lines.filter((l) => l.kind === "service").map((l) => ({ title: l.description, estimatedMinutes: l.minutes })),
        // Without GST every line is charged, and stored, at 0% (as on estimates).
        lines: priced.lines.map((l) => ({
          kind: l.kind,
          garageServiceId: l.garageServiceId,
          partId: l.partId,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discount: l.discount,
          taxRate: l.chargedRate,
        })),
      });
      await setJobStage(tx, ctx, await lockJob(tx, ctx, visit.id), "in_service", "Moved to In Service");
      await addJobEvent(tx, ctx, visit.id, "work_order_created", `Job Card ${wo.number} created`, { workOrderId: wo.id, source: "manual" });
      await logActivity(tx, ctx, { action: "create", entityType: "work_order", entityId: wo.id, summary: `Created Job Card ${wo.number} for ${veh.registrationNo} (${visit.jobNumber})` });
      return { id: wo.id, number: wo.number, jobNumber: visit.jobNumber, jobId: visit.id };
    });
    emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "checked_in", { jobId: r.jobId }));
    return { ok: true, data: { id: r.id, number: r.number, jobNumber: r.jobNumber }, message: `Job Card ${r.number} created.` };
  } catch (err) {
    return known(err);
  }
}

export async function startWork(id: string) {
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => startWorkOrder(tx, ctx, id)), (r) => `Work started on ${r.number}.`);
}

export async function updateTask(id: string, taskId: string, status: string) {
  if (!isUuid(taskId) || !(TASK_STATUSES as readonly string[]).includes(status)) return { ok: false as const, message: "That task is no longer on the job card." };
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => setTaskStatus(tx, ctx, id, taskId, status as TaskStatus)), (r) => `${r.title}: ${r.status === "done" ? "done" : r.status === "skipped" ? "skipped" : "not done"}.`);
}

export async function pauseWork(id: string) {
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => pauseWorkOrder(tx, ctx, id)), (r) => `${r.number} paused.`);
}

export async function resumeWork(id: string) {
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => resumeWorkOrder(tx, ctx, id)), (r) => `${r.number} resumed.`);
}

/** QC is on for the garage when its session has the module (plan, overrides and Settings → Workflow). */
const qcOn = (ctx: GarageContext) => ctx.access.modules.includes("qc");

export async function markWorkComplete(id: string) {
  return run(
    "job_sheets",
    "edit",
    id,
    async (ctx) => {
      const r = await db.transaction((tx) => completeWork(tx, ctx, id, { qc: qcOn(ctx) }));
      if (r.completed) emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "ready_for_delivery", { workOrderId: id }));
      return r;
    },
    (r) => {
      const parts = r.issued ? `; ${r.issued} ${r.issued === 1 ? "part" : "parts"} issued from stock` : "";
      return r.completed ? `${r.number} completed and its invoice drafted${parts}.` : `${r.number} is waiting for QC${parts}.`;
    },
  );
}

/** Work Complete with parts still pending: issues them anyway (stock may go negative). Job Cards settings right. */
export async function forceCloseSheet(id: string, input: ReasonInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "settings");
  if (g.error) return g.error;
  // Work Complete itself needs edit; settings alone doesn't stand in for it.
  if (!can(g.ctx.access, "job_sheets", "edit")) return { ok: false, message: "You don't have permission to do that." };
  if (!isUuid(id)) return GONE;
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Give a reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const ctx = g.ctx;
    const r = await db.transaction((tx) => forceCompleteWork(tx, ctx, id, { qc: qcOn(ctx), reason: parsed.data.reason }));
    if (r.completed) emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "ready_for_delivery", { workOrderId: id }));
    const parts = `${r.issued} ${r.issued === 1 ? "part" : "parts"} issued${r.belowZero ? `, ${r.belowZero} now below zero in stock` : ""}`;
    return { ok: true, data: undefined, message: r.completed ? `${r.number} force closed and its invoice drafted; ${parts}.` : `${r.number} force closed and waiting for QC; ${parts}.` };
  } catch (err) {
    return known(err);
  }
}

/** Complete a sheet still waiting for QC after the garage switched QC off. */
export async function markCompletedWithoutQc(id: string) {
  return run(
    "job_sheets",
    "edit",
    id,
    async (ctx) => {
      const r = await db.transaction((tx) => completeAwaitingQc(tx, ctx, id, { qc: qcOn(ctx) }));
      emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "ready_for_delivery", { workOrderId: id }));
      return r;
    },
    (r) => `${r.number} completed and its invoice drafted.`,
  );
}

/** A PO is an inventory document: needs Inventory "create" as well as seeing the sheet. */
export async function createPoForShortages(id: string): Promise<ActionResult<{ id: string; number: string }>> {
  const g = await guard("inventory", "create");
  if (g.error) return g.error;
  if (!can(g.ctx.access, "job_sheets", "view")) return { ok: false, message: "You don't have permission to do that." };
  if (!isUuid(id)) return GONE;
  try {
    const po = await db.transaction((tx) => raisePurchaseOrderForShortages(tx, g.ctx, id));
    return { ok: true, data: po, message: `${po.number} saved as a draft. Place it with the supplier from Purchase Orders.` };
  } catch (err) {
    return known(err);
  }
}

export async function reopenSheet(id: string, input: ReopenInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "settings");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = reopenSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose a reason.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const reason = reopenReasonText(parsed.data);
  try {
    const r = await db.transaction((tx) => reopenWorkOrder(tx, g.ctx, id, reason));
    return { ok: true, data: undefined, message: `${r.number} reopened.` };
  } catch (err) {
    return known(err);
  }
}

export async function returnWithoutRepairFromSheet(id: string, input: RwrInput): Promise<ActionResult> {
  const g = await guard("rwr", "create");
  if (g.error) return g.error;
  if (!can(g.ctx.access, "job_sheets", "view")) return { ok: false, message: "You don't have permission to do that." };
  if (!isUuid(id)) return GONE;
  const parsed = rwrSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => returnSheetWithoutRepair(tx, g.ctx, id, { reason: parsed.data.reason, note: parsed.data.note ?? null }));
    return { ok: true, data: undefined, message: `${r.number} closed as RWR. Reserved parts went back to stock.` };
  } catch (err) {
    return known(err);
  }
}

export async function assignSheet(id: string, input: AssignInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  try {
    const r = await db.transaction((tx) =>
      assignWorkOrder(tx, g.ctx, id, {
        engineerStaffId: v.engineerStaffId,
        bayId: v.bayId,
        expectedDeliveryAt: v.expectedDate ? indiaDateTime(v.expectedDate, v.expectedTime) : null,
      }),
    );
    return { ok: true, data: undefined, message: `${r.number} updated.` };
  } catch (err) {
    return known(err);
  }
}

export async function saveInstructions(id: string, input: { instructions: string }): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = instructionsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Instructions are too long.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    await db.transaction((tx) => updateInstructions(tx, g.ctx, id, parsed.data.instructions));
    return { ok: true, data: undefined, message: "Instructions saved." };
  } catch (err) {
    return known(err);
  }
}

export async function addLine(id: string, input: AddLineInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = addLineSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  if (v.kind === "service" && !hasFeature(g.ctx.access, "job_services")) return { ok: false, message: "Services aren't turned on for job cards in this garage. Add the work as labour instead." };
  const garageId = g.ctx.garage.id;
  try {
    const r = await db.transaction(async (tx) => {
      let line: PricedLineDraft;
      if (v.kind === "service") {
        const [s] = await tx
          .select({ id: garageService.id, name: garageService.name, taxRate: garageService.taxRate })
          .from(garageService)
          .where(liveInGarage(garageService, garageId, isOwnService, eq(garageService.id, v.garageServiceId), eq(garageService.isActive, true)));
        if (!s) throw new WorkOrderError("That service isn't in the catalogue.");
        line = { kind: "service", garageServiceId: s.id, description: s.name, quantity: v.quantity, unitPrice: v.unitPrice, discount: v.discount, taxRate: s.taxRate };
      } else if (v.kind === "part" && !v.partId) {
        // Outside part: billed on the job card, not reserved or taken from stock.
        line = { kind: "part", partId: null, description: v.description!, quantity: v.quantity, unitPrice: v.unitPrice, discount: v.discount, taxRate: v.taxRate!, underWarranty: v.underWarranty };
      } else if (v.kind === "part") {
        const [p] = await tx
          .select({ id: part.id, name: part.name, taxRate: part.taxRate })
          .from(part)
          .where(and(eq(part.id, v.partId), eq(part.garageId, garageId), isNull(part.deletedAt), eq(part.isActive, true)));
        if (!p) throw new WorkOrderError("That part isn't in the catalogue.");
        line = { kind: "part", partId: p.id, description: p.name, quantity: v.quantity, unitPrice: v.unitPrice, discount: v.discount, taxRate: p.taxRate, underWarranty: v.underWarranty };
      } else {
        // Labour or another charge: one price for the job.
        line = { kind: v.kind, description: v.description, quantity: "1", unitPrice: v.unitPrice, discount: v.discount, taxRate: v.taxRate, unit: null };
      }
      const added = await addSheetLine(tx, g.ctx, id, line);
      // A service's parts, as ticked in the form, go on in the same transaction.
      const withParts: string[] = [];
      let short = added.pending;
      if (v.kind === "service" && v.parts?.length) {
        const ps = await tx
          .select({ id: part.id, name: part.name, taxRate: part.taxRate, sellingPrice: part.sellingPrice })
          .from(part)
          .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), eq(part.isActive, true), inArray(part.id, v.parts.map((x) => x.partId))));
        const byId = new Map(ps.map((p) => [p.id, p]));
        for (const want of v.parts) {
          const p = byId.get(want.partId);
          if (!p) throw new WorkOrderError("A part for this service is no longer in your inventory.");
          const r = await addSheetLine(tx, g.ctx, id, { kind: "part", partId: p.id, description: p.name, quantity: want.quantity, unitPrice: p.sellingPrice, discount: 0, taxRate: p.taxRate });
          short ||= r.pending;
          withParts.push(p.name);
        }
      }
      return { ...added, pending: short, description: line.description, withParts };
    });
    const what = r.withParts.length ? `${r.description} and ${r.withParts.length} ${r.withParts.length === 1 ? "part" : "parts"}` : r.description;
    return { ok: true, data: undefined, message: r.pending ? `${what} added. Not enough in stock: a part line is pending.` : `${what} added to ${r.number}.` };
  } catch (err) {
    return known(err);
  }
}

export async function addRequestToSheet(id: string, input: { text: string }): Promise<ActionResult> {
  const text = String(input?.text ?? "").trim();
  if (text.length < 2 || text.length > 160) return { ok: false, message: "Describe the requested service (2 to 160 characters).", fieldErrors: { text: ["Describe the requested service."] } };
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => addRequestedService(tx, ctx, id, text)), (r) => `${r.title} added to ${r.number}.`);
}

export async function removeLine(id: string, lineId: string) {
  if (!isUuid(lineId)) return { ok: false as const, message: "That line is no longer on the job card." };
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => removeSheetLine(tx, ctx, id, lineId)), (r) => `${r.description} removed.`);
}

export async function addRecommendationToSheet(id: string, input: RecommendationFormInput): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = recommendationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  try {
    await db.transaction((tx) => addRecommendation(tx, g.ctx, id, { text: v.text, priority: v.priority, dueKm: v.dueKm, dueDate: v.dueDate ? indiaDateTime(v.dueDate, "00:00") : null }));
    return { ok: true, data: undefined, message: "Recommendation added." };
  } catch (err) {
    return known(err);
  }
}

export async function removeRecommendation(id: string, recommendationId: string) {
  if (!isUuid(recommendationId)) return { ok: false as const, message: "That recommendation no longer exists." };
  return run("job_sheets", "edit", id, (ctx) => db.transaction((tx) => deleteRecommendation(tx, ctx, id, recommendationId)), () => "Recommendation removed.");
}

/** Check and store a job card photo; `problem` is a message for the person who chose it. */
async function storeInspectionPhoto(garageId: string, file: File): Promise<{ url: string } | { problem: string }> {
  const problem = imageProblem(file, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES });
  if (problem) return { problem };
  try {
    return { url: await putPublicImage(`garages/${garageId}/inspection`, file) };
  } catch (err) {
    if (err instanceof StorageNotConfiguredError || err instanceof ImageContentError || err instanceof ImageTooLargeError) return { problem: err.message };
    throw err;
  }
}

/**
 * Add an inspection point from the job card or the phone page: the fields and an optional photo
 * of the defective part arrive as FormData. The photo is stored first; if the point can't be
 * saved, the file is removed again.
 */
export async function addInspectionPointToSheet(id: string, form: FormData): Promise<ActionResult<{ id: string }>> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = inspectionPointSchema.safeParse({ title: form.get("title") ?? "", result: form.get("result") ?? "", note: form.get("note") ?? "" });
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const file = form.get("photo");
  let photoUrl: string | null = null;
  if (file instanceof File && file.size > 0) {
    const stored = await storeInspectionPhoto(g.ctx.garage.id, file);
    if ("problem" in stored) return { ok: false, message: stored.problem, fieldErrors: { photo: [stored.problem] } };
    photoUrl = stored.url;
  }
  try {
    const r = await db.transaction((tx) => addInspectionPoint(tx, g.ctx, id, { ...parsed.data, photoUrl }));
    return { ok: true, data: { id: r.id }, message: `Added to ${r.number}.` };
  } catch (err) {
    await deletePublicImage(photoUrl);
    return known(err);
  }
}

/** Add one Before or After photo: the phase, the photo and, if typed, the area it shows. */
export async function addConditionPhoto(id: string, form: FormData): Promise<ActionResult<{ id: string }>> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  const parsed = conditionPhotoSchema.safeParse({ phase: form.get("phase") ?? "", area: form.get("area") ?? "" });
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const file = form.get("photo");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a photo.", fieldErrors: { photo: ["Choose a photo."] } };
  const stored = await storeInspectionPhoto(g.ctx.garage.id, file);
  if ("problem" in stored) return { ok: false, message: stored.problem, fieldErrors: { photo: [stored.problem] } };
  const { phase, area } = parsed.data;
  try {
    const r = await db.transaction((tx) => addInspectionPoint(tx, g.ctx, id, { title: photoTitle(phase, area), result: "ok", note: null, photoUrl: stored.url, phase }));
    return { ok: true, data: { id: r.id }, message: `${PHASE_LABELS[phase]} photo added to ${r.number}.` };
  } catch (err) {
    await deletePublicImage(stored.url);
    return known(err);
  }
}

/** The car's size, saved on the vehicle for this and later visits. Lines already on the card keep their price. */
export async function setCarSize(id: string, size: string): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  if (!isCarSize(size)) return { ok: false, message: "Choose a car size." };
  try {
    const r = await db.transaction((tx) => setVehicleCarSize(tx, g.ctx, id, size));
    return { ok: true, data: undefined, message: `${r.registrationNo} is priced as ${CAR_SIZE_LABELS[size]}. Services already added keep their price.` };
  } catch (err) {
    return known(err);
  }
}

export async function removeInspectionPoint(id: string, pointId: string): Promise<ActionResult> {
  const g = await guard("job_sheets", "edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return GONE;
  if (!isUuid(pointId)) return { ok: false, message: "That inspection point no longer exists." };
  try {
    const r = await db.transaction((tx) => deleteInspectionPoint(tx, g.ctx, id, pointId));
    await deletePublicImage(r.photoUrl);
    return { ok: true, data: undefined, message: `${r.title} removed.` };
  } catch (err) {
    return known(err);
  }
}
