"use server";

import { can } from "@bms-carvolf/authorization/access";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { GONE_RESULT, isUuid } from "../../lib/validation";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { db } from "../../server/db";
import type { Tx } from "../../server/db/types";
import type { z } from "zod";
import * as service from "./service";
import { appointmentSchema, reasonSchema, slotSchema, type AppointmentInput, type ReasonInput, type SlotInput } from "./schemas";

/*
 * Appointments actions: assertCan("appointments", …) first, Zod, then one transaction in the service
 * (which locks the row and writes activity_log). Rule violations come back as a message.
 */

function known(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError || err instanceof service.AppointmentError) return { ok: false, message: err.message };
  throw err;
}
const invalid = (error: z.ZodError): ActionResult<never> => ({ ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(error) });

/** The shared path for changing one record: right, id, form, transaction, message. */
async function change<S extends z.ZodType, R>(id: string, schema: S | null, input: unknown, work: (tx: Tx, ctx: GarageContext, v: z.output<S>) => Promise<R>, message: (r: R) => string): Promise<ActionResult> {
  try {
    const ctx = await assertCan("appointments", "edit");
    if (!isUuid(id)) return GONE_RESULT;
    const parsed = schema?.safeParse(input);
    if (parsed && !parsed.success) return invalid(parsed.error);
    const r = await db.transaction((tx) => work(tx, ctx, parsed?.data as z.output<S>));
    return { ok: true, data: undefined, message: message(r) };
  } catch (err) {
    return known(err);
  }
}

export async function createAppointment(input: AppointmentInput): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await assertCan("appointments", "create");
    const parsed = appointmentSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const r = await db.transaction((tx) => service.bookAppointment(tx, ctx, parsed.data));
    return { ok: true, data: { id: r.id }, message: `${r.contactName} booked for ${formatDateTime(r.scheduledFor)}.` };
  } catch (err) {
    return known(err);
  }
}

export async function confirmAppointment(id: string, input: SlotInput): Promise<ActionResult> {
  return change(id, slotSchema, input, (tx, ctx, v) => service.confirmAppointment(tx, ctx, id, v), (r) => `Confirmed for ${formatDateTime(r.scheduledFor)}.`);
}

export async function rescheduleAppointment(id: string, input: SlotInput): Promise<ActionResult> {
  return change(id, slotSchema, input, (tx, ctx, v) => service.rescheduleAppointment(tx, ctx, id, v), (r) => `Moved to ${formatDateTime(r.scheduledFor)}.`);
}

export async function declineAppointment(id: string, input: ReasonInput): Promise<ActionResult> {
  return change(id, reasonSchema, input, (tx, ctx, v) => service.declineAppointment(tx, ctx, id, v.reason), (r) => `${r.contactName}'s request declined.`);
}

export async function cancelAppointment(id: string, input: ReasonInput): Promise<ActionResult> {
  return change(id, reasonSchema, input, (tx, ctx, v) => service.cancelAppointment(tx, ctx, id, v.reason), (r) => `${r.contactName}'s appointment cancelled.`);
}

export async function markNoShow(id: string): Promise<ActionResult> {
  return change(id, null, null, (tx, ctx) => service.markNoShow(tx, ctx, id), (r) => `${r.contactName} marked as a no-show.`);
}

/** `customerId` links an existing customer; null adds a new one, which also needs the Customers create right. */
export async function acceptRegistration(id: string, customerId: string | null): Promise<ActionResult<{ customerId: string }>> {
  try {
    const ctx = await assertCan("appointments", "edit");
    if (!isUuid(id) || (customerId !== null && !isUuid(customerId))) return GONE_RESULT;
    if (customerId === null) await assertCan("customers", "create");
    const r = await db.transaction((tx) => service.acceptRegistration(tx, ctx, id, { customerId, addVehicle: can(ctx.access, "vehicles", "create") }));
    const car = {
      added: " Their vehicle was added too.",
      known: "",
      none: "",
      skipped: " Their vehicle wasn't added: you don't have the right to add vehicles.",
      other_owner: " Their vehicle is already in your garage under another customer. Check who owns it now.",
    }[r.vehicle];
    return { ok: true, data: { customerId: r.customerId }, message: `${r.created ? `${r.customerName} added as a customer.` : `Linked to ${r.customerName}.`}${car}` };
  } catch (err) {
    return known(err);
  }
}

export async function declineRegistration(id: string, input: ReasonInput): Promise<ActionResult> {
  return change(id, reasonSchema, input, (tx, ctx, v) => service.declineRegistration(tx, ctx, id, v.reason), (r) => `${r.name}'s registration declined.`);
}
