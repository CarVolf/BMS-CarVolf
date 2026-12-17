"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../../server/db";
import { customer, job, vehicle, vehicleOwnership, vehicleVariant } from "@bms-carvolf/database/schema";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { registrationKey } from "../../lib/numbering";
import { isValidRegistration } from "../../lib/validation";
import { findVehicleByRegistration, isUuid, OPEN_STAGES, searchOwnerOptions } from "./queries";
import { newQrToken } from "./qr-token";
import { OwnershipError, transferOwnership } from "./ownership";
import { vehicleOptionErrors } from "../master/vehicle-option-check";
import {
  changeOwnerSchema,
  createVehicleSchema,
  vehicleSchema,
  type CreateVehicleInput,
  type OwnerOption,
  type VehicleInput,
  type VehicleValues,
} from "./schemas";

/** Same shape as customers/actions.ts: assertCan → Zod → one transaction with logActivity → ActionResult. */

type ExistingVehicle = { id: string; registrationNo: string; make: string; model: string; ownerName: string };

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

/** Postgres unique violation, whether or not the driver error is wrapped by Drizzle. */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

const DUPLICATE_REG = "This registration is already in your garage.";

function toRow(v: VehicleValues) {
  return {
    registrationNo: v.registrationNo,
    registrationKey: registrationKey(v.registrationNo),
    make: v.make,
    model: v.model,
    variant: v.variant ?? null,
    variantId: v.variantId ?? null,
    year: v.year ?? null,
    fuel: v.fuel ?? null,
    transmission: v.transmission ?? null,
    colour: v.colour ?? null,
    vin: v.vin ?? null,
    engineNo: v.engineNo ?? null,
    odometerKm: v.odometerKm ?? null,
    insuranceProvider: v.insuranceProvider ?? null,
    insurancePolicyNo: v.insurancePolicyNo ?? null,
    insuranceExpiry: v.insuranceExpiry ?? null,
    pucExpiry: v.pucExpiry ?? null,
    rcExpiry: v.rcExpiry ?? null,
    warrantyExpiry: v.warrantyExpiry ?? null,
    nextServiceDue: v.nextServiceDue ?? null,
    nextServiceKm: v.nextServiceKm ?? null,
    notes: v.notes ?? null,
  };
}

/** A variant id from the client must exist in the master; otherwise keep the text and drop the link. */
async function verifiedVariantId(id: string | undefined): Promise<string | null> {
  if (!id) return null;
  const [row] = await db.select({ id: vehicleVariant.id }).from(vehicleVariant).where(eq(vehicleVariant.id, id));
  return row?.id ?? null;
}

/** Live duplicate check for the registration field. */
export async function checkRegistration(registration: string, excludeId?: string): Promise<ActionResult<{ existing: ExistingVehicle | null }>> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "view");
  } catch (err) {
    return forbidden(err);
  }
  if (typeof registration !== "string" || !isValidRegistration(registration)) return { ok: true, data: { existing: null } };
  const existing = await findVehicleByRegistration(ctx.garage.id, registration, isUuid(excludeId) ? excludeId : undefined);
  return { ok: true, data: { existing } };
}

/** Owner picker: up to 10 customers by name, mobile or code. */
export async function searchOwners(q: string): Promise<ActionResult<OwnerOption[]>> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "view");
  } catch (err) {
    return forbidden(err);
  }
  if (typeof q !== "string") return { ok: true, data: [] };
  return { ok: true, data: await searchOwnerOptions(ctx.garage.id, q.slice(0, 100)) };
}

export async function createVehicle(input: CreateVehicleInput): Promise<ActionResult<{ id: string } | { existing: ExistingVehicle }>> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "create");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = createVehicleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;

  const optionErrors = await vehicleOptionErrors({ fuel: v.fuel, transmission: v.transmission });
  if (optionErrors) return { ok: false, message: "Check the highlighted fields.", fieldErrors: optionErrors };
  const [owner] = await db.select({ id: customer.id, name: customer.name }).from(customer).where(liveInGarage(customer, g, eq(customer.id, v.customerId)));
  if (!owner) return { ok: false, message: "Choose the owner again; that customer is no longer available.", fieldErrors: { customerId: ["Choose the owner."] } };

  const existing = await findVehicleByRegistration(g, v.registrationNo);
  if (existing) return { ok: true, data: { existing } };

  const row = { ...toRow(v), variantId: await verifiedVariantId(v.variantId) };
  try {
    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(vehicle)
        .values({ garageId: g, customerId: owner.id, qrToken: newQrToken(), createdBy: ctx.user.id, ...row })
        .returning({ id: vehicle.id });
      await tx.insert(vehicleOwnership).values({ garageId: g, vehicleId: inserted!.id, customerId: owner.id, changedBy: ctx.user.id });
      await logActivity(tx, ctx, {
        action: "create",
        entityType: "vehicle",
        entityId: inserted!.id,
        summary: `Added ${v.registrationNo} (${v.make} ${v.model}) for ${owner.name}`,
      });
      return inserted!;
    });
    return { ok: true, data: created, message: `${v.registrationNo} added.` };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, message: DUPLICATE_REG, fieldErrors: { registrationNo: [DUPLICATE_REG] } };
    throw err;
  }
}

export async function updateVehicle(id: string, input: VehicleInput): Promise<ActionResult<{ id: string } | { existing: ExistingVehicle }>> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "edit");
  } catch (err) {
    return forbidden(err);
  }
  if (!isUuid(id)) return { ok: false, message: "This vehicle no longer exists." };
  const parsed = vehicleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;

  const [before] = await db.select().from(vehicle).where(liveInGarage(vehicle, g, eq(vehicle.id, id)));
  if (!before) return { ok: false, message: "This vehicle no longer exists." };

  const optionErrors = await vehicleOptionErrors({ fuel: v.fuel, transmission: v.transmission }, { fuel: before.fuel, transmission: before.transmission });
  if (optionErrors) return { ok: false, message: "Check the highlighted fields.", fieldErrors: optionErrors };
  const next = { ...toRow(v), variantId: await verifiedVariantId(v.variantId) };
  if (next.registrationKey !== before.registrationKey) {
    const existing = await findVehicleByRegistration(g, v.registrationNo, id);
    if (existing) return { ok: true, data: { existing } };
  }

  try {
    await db.transaction(async (tx) => {
      await tx.update(vehicle).set(next).where(and(eq(vehicle.id, id), eq(vehicle.garageId, g)));
      const changed = Object.fromEntries(
        Object.entries(next).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(before[k as keyof typeof before])),
      );
      const prev = Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]]));
      await logActivity(tx, ctx, { action: "update", entityType: "vehicle", entityId: id, summary: `Updated ${v.registrationNo}`, before: prev, after: changed });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, message: DUPLICATE_REG, fieldErrors: { registrationNo: [DUPLICATE_REG] } };
    throw err;
  }
  return { ok: true, data: { id }, message: "Vehicle updated." };
}

/** Closes the open ownership row, opens a new one and moves vehicle.customer_id, in one transaction. */
export async function changeVehicleOwner(id: string, input: { customerId: string }): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "edit");
  } catch (err) {
    return forbidden(err);
  }
  if (!isUuid(id)) return { ok: false, message: "This vehicle no longer exists." };
  const parsed = changeOwnerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose the new owner.", fieldErrors: fieldErrorsFrom(parsed.error) };

  try {
    const r = await db.transaction((tx) => transferOwnership(tx, ctx, { vehicleId: id, customerId: parsed.data.customerId }));
    return { ok: true, data: undefined, message: `${r.registrationNo} now belongs to ${r.toName}.` };
  } catch (err) {
    if (err instanceof OwnershipError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function setVehicleStatus(id: string, status: "active" | "inactive"): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "edit");
  } catch (err) {
    return forbidden(err);
  }
  if (!isUuid(id) || (status !== "active" && status !== "inactive")) return { ok: false, message: "This vehicle no longer exists." };
  const g = ctx.garage.id;
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(vehicle)
      .set({ status })
      .where(and(eq(vehicle.id, id), eq(vehicle.garageId, g), isNull(vehicle.deletedAt)))
      .returning({ registrationNo: vehicle.registrationNo });
    if (row) {
      await logActivity(tx, ctx, {
        action: "status_change",
        entityType: "vehicle",
        entityId: id,
        summary: `Marked ${row.registrationNo} ${status === "active" ? "active" : "inactive"}`,
        after: { status },
      });
    }
    return row;
  });
  if (!result) return { ok: false, message: "This vehicle no longer exists." };
  return { ok: true, data: undefined, message: `${result.registrationNo} marked ${status === "active" ? "active" : "inactive"}.` };
}

/** Archive (soft delete). Blocked while the vehicle has an open job. */
export async function archiveVehicle(id: string): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("vehicles", "delete");
  } catch (err) {
    return forbidden(err);
  }
  if (!isUuid(id)) return { ok: false, message: "This vehicle no longer exists." };
  const g = ctx.garage.id;
  const [open] = await db
    .select({ id: job.id })
    .from(job)
    .where(and(eq(job.garageId, g), eq(job.vehicleId, id), inArray(job.stage, [...OPEN_STAGES])))
    .limit(1);
  if (open) return { ok: false, message: "This vehicle is in the workshop. Close the job first." };

  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(vehicle)
      .set({ deletedAt: new Date() })
      .where(and(eq(vehicle.id, id), eq(vehicle.garageId, g), isNull(vehicle.deletedAt)))
      .returning({ registrationNo: vehicle.registrationNo });
    if (row) await logActivity(tx, ctx, { action: "archive", entityType: "vehicle", entityId: id, summary: `Archived ${row.registrationNo}` });
    return row;
  });
  if (!result) return { ok: false, message: "This vehicle no longer exists." };
  return { ok: true, data: undefined, message: `${result.registrationNo} archived.` };
}
