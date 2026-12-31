import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { appointment, customer, customerAccount, customerAccountVehicle, customerLink, vehicle, vehicleOwnership } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { appointmentStatus as STATUS_TAGS } from "../../config/status";
import { registrationKey } from "../../lib/numbering";
import { logActivity, type AuditAction } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import { inBranches, scopeOf } from "../../server/db/record-scope";
import { allocateNumber } from "../../server/db/sequence";
import type { Tx } from "../../server/db/types";
import { JobError } from "../jobs/service";
import { newQrToken } from "../vehicles/qr-token";
import { canBecome, istInstant, type AppointmentStatus, type AppointmentValues, type SlotInput } from "./schemas";

/*
 * Appointments and customer registrations, the garage's side. Every function runs in the caller's
 * transaction, locks the row it changes and writes activity_log. The customer's side (asking for one,
 * cancelling it) belongs to CarVolf-API and must go through the same status rules.
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff" | "branch" | "branches">;
export type AppointmentRow = typeof appointment.$inferSelect;

/** A JobError, so Check-In and Create Job Card show its message like any other refusal. */
export class AppointmentError extends JobError {
  constructor(message: string) {
    super(message);
    this.name = "AppointmentError";
  }
}

async function lockAppointment(tx: Tx, ctx: Actor, id: string): Promise<AppointmentRow> {
  const { garageId, branchIds } = scopeOf(ctx);
  const [row] = await tx
    .select()
    .from(appointment)
    .where(and(eq(appointment.id, id), eq(appointment.garageId, garageId), inBranches(appointment.branchId, branchIds)))
    .for("update");
  if (!row) throw new AppointmentError("This appointment no longer exists.");
  return row;
}

async function move(tx: Tx, ctx: Actor, id: string, to: AppointmentStatus, set: Partial<typeof appointment.$inferInsert>, log: { action: AuditAction; text: string }): Promise<AppointmentRow> {
  const current = await lockAppointment(tx, ctx, id);
  if (!canBecome(current.status, to)) throw new AppointmentError(`This appointment is ${STATUS_TAGS[current.status].label.toLowerCase()}. Refresh the page.`);
  const [row] = await tx
    .update(appointment)
    .set({ ...set, status: to })
    .where(and(eq(appointment.id, id), eq(appointment.garageId, ctx.garage.id)))
    .returning();
  await logActivity(tx, ctx, { action: log.action, entityType: "appointment", entityId: id, summary: `${log.text} ${current.contactName}'s appointment on ${formatDateTime(row!.scheduledFor)}` });
  return row!;
}

/** Staff book for a caller: confirmed at once, because the garage itself agreed the time. */
export async function bookAppointment(tx: Tx, ctx: Actor, v: AppointmentValues): Promise<AppointmentRow> {
  const at = istInstant(v.date, v.time);
  const [row] = await tx
    .insert(appointment)
    .values({
      garageId: ctx.garage.id,
      branchId: ctx.branch.id,
      status: "confirmed",
      bookedVia: "staff",
      contactName: v.name,
      contactPhone: v.phone,
      registrationNo: v.registrationNo ?? null,
      vehicleName: v.vehicleName ?? null,
      problem: v.work,
      notes: v.notes ?? null,
      requestedFor: at,
      scheduledFor: at,
      confirmedAt: new Date(),
      createdBy: ctx.user.id,
    })
    .returning();
  await logActivity(tx, ctx, { action: "create", entityType: "appointment", entityId: row!.id, summary: `Booked ${v.name} for ${formatDateTime(at)}` });
  return row!;
}

/** Confirm a request, at the time asked for or another the customer agreed to. */
export function confirmAppointment(tx: Tx, ctx: Actor, id: string, slot: SlotInput) {
  return move(tx, ctx, id, "confirmed", { scheduledFor: istInstant(slot.date, slot.time), confirmedAt: new Date() }, { action: "approve", text: "Confirmed" });
}

/** Move a confirmed appointment to another time. */
export async function rescheduleAppointment(tx: Tx, ctx: Actor, id: string, slot: SlotInput): Promise<AppointmentRow> {
  const current = await lockAppointment(tx, ctx, id);
  if (current.status !== "confirmed") throw new AppointmentError(`This appointment is ${STATUS_TAGS[current.status].label.toLowerCase()}, so its time can't change.`);
  const at = istInstant(slot.date, slot.time);
  const [row] = await tx
    .update(appointment)
    .set({ scheduledFor: at })
    .where(and(eq(appointment.id, id), eq(appointment.garageId, ctx.garage.id)))
    .returning();
  await logActivity(tx, ctx, {
    action: "update",
    entityType: "appointment",
    entityId: id,
    summary: `Moved ${current.contactName}'s appointment from ${formatDateTime(current.scheduledFor)} to ${formatDateTime(at)}`,
  });
  return row!;
}

export function declineAppointment(tx: Tx, ctx: Actor, id: string, reason: string) {
  return move(tx, ctx, id, "declined", { closedAt: new Date(), closedReason: reason, closedBy: "staff" }, { action: "reject", text: "Declined" });
}

export function cancelAppointment(tx: Tx, ctx: Actor, id: string, reason: string) {
  return move(tx, ctx, id, "cancelled", { closedAt: new Date(), closedReason: reason, closedBy: "staff" }, { action: "status_change", text: "Cancelled" });
}

export async function markNoShow(tx: Tx, ctx: Actor, id: string): Promise<AppointmentRow> {
  const current = await lockAppointment(tx, ctx, id);
  if (current.status === "confirmed" && current.scheduledFor.getTime() > Date.now()) throw new AppointmentError("This appointment's time hasn't come yet. Cancel it if they aren't coming.");
  return move(tx, ctx, id, "no_show", { closedAt: new Date() }, { action: "status_change", text: "Marked no-show:" });
}

/**
 * The vehicle arrived and its job is open: called by Check-In and Create Job Card inside their own
 * transaction, so a booking and its visit are saved together. The records on the job become the booking's.
 */
export async function arriveForAppointment(tx: Tx, ctx: Actor, id: string, visit: { jobId: string; jobNumber: string; vehicleId: string; customerId: string }): Promise<void> {
  const current = await lockAppointment(tx, ctx, id);
  if (current.branchId !== ctx.branch.id) throw new AppointmentError("This appointment is at another branch. Switch to that branch first.");
  if (current.status === "requested") throw new AppointmentError("Confirm this appointment before checking the vehicle in.");
  await move(
    tx,
    ctx,
    id,
    "checked_in",
    { closedAt: new Date(), jobId: visit.jobId, vehicleId: visit.vehicleId, customerId: visit.customerId },
    { action: "status_change", text: `Checked in as ${visit.jobNumber}:` },
  );
}

// ---------- Registrations from the customer app ----------

async function lockRegistration(tx: Tx, ctx: Actor, id: string) {
  const [link] = await tx
    .select()
    .from(customerLink)
    .where(and(eq(customerLink.id, id), eq(customerLink.garageId, ctx.garage.id)))
    .for("update");
  if (!link) throw new AppointmentError("This registration no longer exists.");
  if (link.status !== "requested") throw new AppointmentError("This registration was already answered. Refresh the page.");
  const [account] = await tx.select({ name: customerAccount.name, phone: customerAccount.phoneNumber }).from(customerAccount).where(eq(customerAccount.id, link.customerAccountId));
  if (!account?.phone) throw new AppointmentError("This registration has no mobile number yet.");
  return { link, account: { name: account.name, phone: account.phone } };
}

export type AcceptResult = { customerId: string; customerName: string; created: boolean; vehicle: "added" | "known" | "other_owner" | "skipped" | "none" };

/**
 * Accept a registration: link it to the customer record staff chose, or to a new one. From then on the
 * customer can see that record's visits, so staff decide it and a matching email or number never does. Their car
 * is added when the garage doesn't have it; one that belongs to someone else is left alone for staff.
 */
export async function acceptRegistration(tx: Tx, ctx: Actor, id: string, opts: { customerId: string | null; addVehicle: boolean }): Promise<AcceptResult> {
  const g = ctx.garage.id;
  const { link, account } = await lockRegistration(tx, ctx, id);

  let owner: { id: string; name: string };
  if (opts.customerId) {
    const [c] = await tx
      .select({ id: customer.id, name: customer.name })
      .from(customer)
      .where(liveInGarage(customer, g, eq(customer.id, opts.customerId)))
      .for("update");
    if (!c) throw new AppointmentError("That customer is no longer available. Search again.");
    const [taken] = await tx
      .select({ id: customerLink.id })
      .from(customerLink)
      .where(and(eq(customerLink.garageId, g), eq(customerLink.customerId, c.id), eq(customerLink.status, "linked")));
    if (taken) throw new AppointmentError(`${c.name} is already linked to another CarVolf app account.`);
    owner = c;
  } else {
    const code = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "customer" });
    const [c] = await tx
      .insert(customer)
      .values({ garageId: g, code, name: account.name, phone: account.phone, whatsapp: account.phone, createdBy: ctx.user.id })
      .returning({ id: customer.id, name: customer.name });
    await logActivity(tx, ctx, { action: "create", entityType: "customer", entityId: c!.id, summary: `Added customer ${account.name} (${code}) from the CarVolf app` });
    owner = c!;
  }

  const result: AcceptResult = { customerId: owner.id, customerName: owner.name, created: !opts.customerId, vehicle: "none" };
  const [car] = link.accountVehicleId ? await tx.select().from(customerAccountVehicle).where(eq(customerAccountVehicle.id, link.accountVehicleId)) : [];
  if (car) {
    const key = registrationKey(car.registrationNo);
    const [known] = await tx.select({ customerId: vehicle.customerId }).from(vehicle).where(liveInGarage(vehicle, g, eq(vehicle.registrationKey, key)));
    if (known) result.vehicle = known.customerId === owner.id ? "known" : "other_owner";
    else if (!opts.addVehicle) result.vehicle = "skipped";
    else {
      const [v] = await tx
        .insert(vehicle)
        .values({ garageId: g, customerId: owner.id, registrationNo: car.registrationNo, registrationKey: key, make: car.make, model: car.model, fuel: car.fuel, qrToken: newQrToken(), createdBy: ctx.user.id })
        .returning({ id: vehicle.id });
      await tx.insert(vehicleOwnership).values({ garageId: g, vehicleId: v!.id, customerId: owner.id, changedBy: ctx.user.id });
      await logActivity(tx, ctx, { action: "create", entityType: "vehicle", entityId: v!.id, summary: `Added ${car.registrationNo} (${car.make} ${car.model}) for ${owner.name}` });
      result.vehicle = "added";
    }
  }

  await tx
    .update(customerLink)
    .set({ status: "linked", customerId: owner.id, decidedAt: new Date(), decidedBy: ctx.user.id })
    .where(and(eq(customerLink.id, id), eq(customerLink.garageId, g)));
  // Their bookings so far now belong to this record.
  await tx
    .update(appointment)
    .set({ customerId: owner.id, updatedAt: sql`now()` })
    .where(and(eq(appointment.garageId, g), eq(appointment.customerLinkId, id), isNull(appointment.customerId)));
  await logActivity(tx, ctx, { action: "approve", entityType: "customer_link", entityId: id, summary: `Accepted ${account.name}'s registration as ${owner.name}` });
  return result;
}

export async function declineRegistration(tx: Tx, ctx: Actor, id: string, reason: string): Promise<{ name: string }> {
  const { account } = await lockRegistration(tx, ctx, id);
  await tx
    .update(customerLink)
    .set({ status: "declined", declineReason: reason, decidedAt: new Date(), decidedBy: ctx.user.id })
    .where(and(eq(customerLink.id, id), eq(customerLink.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "reject", entityType: "customer_link", entityId: id, summary: `Declined ${account.name}'s registration` });
  return { name: account.name };
}
