import "server-only";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { delivery, gatePass, invoice, workOrder } from "@bms-carvolf/database/schema";

import { allocateNumber } from "../../server/db/sequence";
import { uuidv7 } from "@bms-carvolf/database/id";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { notify } from "../notifications/notify";
import type { Access } from "@bms-carvolf/authorization/access";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { addJobEvent, lockJob, returnWithoutRepair, setJobStage, type JobRow, type RwrReason, type ServiceActor } from "../jobs/service";
import { billHold } from "./release";
import { reopenWorkOrder } from "../job-sheets/workflow";
import { getDocumentSettings } from "../settings/settings-store";
import { hashOtp, newOtp, newScanToken, otpMatches } from "./otp";
import { MANUAL_CHECKS, MANUAL_CHECK_KEYS, MAX_OTP_ATTEMPTS, RELATION_LABELS, type GatePassInput, type ManualCheckKey } from "./schemas";

/*
 * Vehicle delivery: handover checklist, gate pass and release at the gate
 * (docs/architecture/data-model.md §4). Every function runs in the caller's transaction and
 * locks in the order job → delivery → gate pass (job cards come after, as RWR and reopen
 * already lock job → sheet), then writes job_event and activity_log in the same transaction.
 *
 * Rules enforced here, not only in the UI: a gate pass only with every manual check ticked,
 * a bill that no longer holds the vehicle (release.ts), and the visit ready for delivery; release only
 * on a matching scan token or OTP (5 attempts, expiry from settings); RWR only before exit.
 */

export class DeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeliveryError";
  }
}

export type DeliveryRow = typeof delivery.$inferSelect;
export type GatePassRow = typeof gatePass.$inferSelect;

const checkLabel = (key: ManualCheckKey) => MANUAL_CHECKS.find((c) => c.key === key)!.label;

/** Manual items not yet ticked, in display order. */
export function missingChecks(checklist: Record<string, boolean> | null | undefined): ManualCheckKey[] {
  return MANUAL_CHECK_KEYS.filter((k) => !checklist?.[k]);
}

async function findDeliveryForUpdate(tx: Tx, garageId: string, jobId: string): Promise<DeliveryRow | null> {
  const [row] = await tx
    .select()
    .from(delivery)
    .where(and(eq(delivery.jobId, jobId), eq(delivery.garageId, garageId)))
    .for("update");
  return row ?? null;
}

/** What still holds the job's vehicle (release.ts), with its invoices locked so none changes under the answer. */
async function lockedBillHold(tx: Tx, garageId: string, jobId: string) {
  const rows = await tx
    .select()
    .from(invoice)
    .where(and(eq(invoice.garageId, garageId), eq(invoice.jobId, jobId), ne(invoice.status, "void")))
    .orderBy(invoice.id)
    .for("share");
  return billHold(rows);
}

/** Inside a locked job: the delivery row, created (status ready) if the job is ready for delivery. */
async function ensureDeliveryLocked(tx: Tx, ctx: ServiceActor, jobRow: JobRow): Promise<DeliveryRow> {
  const g = ctx.garage.id;
  const existing = await findDeliveryForUpdate(tx, g, jobRow.id);
  if (existing) return existing;
  if (jobRow.stage !== "ready_for_delivery") throw new DeliveryError(`${jobRow.jobNumber} isn't ready for delivery.`);
  await tx.insert(delivery).values({ garageId: g, jobId: jobRow.id, status: "ready" }).onConflictDoNothing({ target: delivery.jobId });
  const row = await findDeliveryForUpdate(tx, g, jobRow.id);
  if (!row) throw new DeliveryError("The delivery record could not be created.");
  await logActivity(tx, ctx, { action: "create", entityType: "delivery", entityId: row.id, summary: `Opened delivery for ${jobRow.jobNumber}` });
  return row;
}

/** Create the delivery row for a ready_for_delivery job if it's missing. */
export async function ensureDelivery(tx: Tx, ctx: ServiceActor, jobId: string): Promise<DeliveryRow> {
  const jobRow = await lockJob(tx, ctx, jobId);
  return ensureDeliveryLocked(tx, ctx, jobRow);
}

/** Revoke every pass of the delivery that is neither verified nor revoked. Returns their numbers. */
async function revokeActivePasses(tx: Tx, garageId: string, deliveryId: string): Promise<string[]> {
  const rows = await tx
    .update(gatePass)
    .set({ revokedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(gatePass.garageId, garageId), eq(gatePass.deliveryId, deliveryId), isNull(gatePass.verifiedAt), isNull(gatePass.revokedAt)))
    .returning({ number: gatePass.number });
  return rows.map((r) => r.number);
}

/** Tick or clear one manual handover item. Locked once a gate pass is issued. */
export async function setChecklistItem(tx: Tx, ctx: ServiceActor, jobId: string, key: ManualCheckKey, value: boolean) {
  if (!MANUAL_CHECK_KEYS.includes(key)) throw new DeliveryError("That isn't a handover check.");
  const jobRow = await lockJob(tx, ctx, jobId);
  if (jobRow.stage !== "ready_for_delivery") throw new DeliveryError(`${jobRow.jobNumber} isn't ready for delivery.`);
  const d = await ensureDeliveryLocked(tx, ctx, jobRow);
  if (d.status !== "ready") throw new DeliveryError("The checklist is locked once the gate pass is issued.");
  if (value) {
    // The vehicle is held under Payments until its bill is cleared; the handover starts after that.
    const hold = await lockedBillHold(tx, ctx.garage.id, jobRow.id);
    if (hold && hold.invoice?.status !== "issued") throw new DeliveryError(`${jobRow.jobNumber} is waiting for payment. Issue ${hold.invoice?.payer === "insurer" ? "the insurer's" : "its"} invoice first.`);
    if (hold) throw new DeliveryError(`${jobRow.jobNumber} is waiting for payment on ${hold.invoice!.number}. Record the payment or allow Pay Later first.`);
  }
  if (!!d.checklist[key] === value) return { label: checkLabel(key), value };
  const checklist: Record<string, boolean> = {};
  for (const k of MANUAL_CHECK_KEYS) checklist[k] = k === key ? value : !!d.checklist[k];
  await tx.update(delivery).set({ checklist, updatedAt: sql`now()` }).where(eq(delivery.id, d.id));
  const label = checkLabel(key);
  await addJobEvent(tx, ctx, jobRow.id, value ? "handover_checked" : "handover_unchecked", `${value ? "Handover" : "Handover cleared"}: ${label.toLowerCase()}`, { key });
  await logActivity(tx, ctx, { action: "update", entityType: "delivery", entityId: d.id, summary: `${label} ${value ? "ticked" : "cleared"} on ${jobRow.jobNumber}` });
  return { label, value };
}

export type IssuedGatePass = {
  id: string;
  number: string;
  /** Plaintext OTP, shown once to the desk user who issued the pass. Never stored or logged. */
  otp: string;
  receiverPhone: string;
  otpExpiresAt: Date;
  revoked: string[];
};

/**
 * Issue a gate pass: every manual check ticked, the job's invoice issued and settled (paid or
 * Pay Later), and the visit ready for delivery. Revokes any earlier un-verified pass.
 */
export async function issueGatePass(tx: Tx, ctx: ServiceActor, jobId: string, input: GatePassInput): Promise<IssuedGatePass> {
  const g = ctx.garage.id;
  const jobRow = await lockJob(tx, ctx, jobId);
  if (jobRow.stage !== "ready_for_delivery") throw new DeliveryError(`${jobRow.jobNumber} isn't ready for delivery.`);
  const d = await ensureDeliveryLocked(tx, ctx, jobRow);
  if (d.status === "delivered") throw new DeliveryError(`${jobRow.jobNumber} has already left the garage.`);

  const missing = missingChecks(d.checklist);
  if (missing.length) {
    throw new DeliveryError(`Finish the handover checklist first: ${missing.map((k) => checkLabel(k).toLowerCase()).join(", ")}.`);
  }
  const hold = await lockedBillHold(tx, g, jobId);
  if (hold && hold.invoice?.status !== "issued") throw new DeliveryError(`Issue the ${hold.invoice?.payer === "insurer" ? "insurer's " : ""}invoice before the gate pass.`);
  if (hold) throw new DeliveryError(`${hold.invoice!.number} isn't paid. Record the payment or allow Pay Later first.`);

  // The ID is optional; when the last 4 are given they must be 4 letters or digits, with the ID type.
  if (input.idProofLast4 != null && !/^[A-Z0-9]{4}$/.test(input.idProofLast4)) throw new DeliveryError("Enter only the last 4 letters or digits of the ID.");
  if (input.idProofLast4 && !input.idProofType) throw new DeliveryError("Choose which ID these 4 characters are from.");
  if (!Number.isInteger(input.odometerOut) || input.odometerOut < 0) throw new DeliveryError("Enter the odometer reading in km.");
  if (jobRow.odometerIn != null && input.odometerOut < jobRow.odometerIn) {
    throw new DeliveryError(`Odometer out can't be less than at check-in (${jobRow.odometerIn.toLocaleString("en-IN")} km).`);
  }

  const revoked = await revokeActivePasses(tx, g, d.id);
  const { gatePassOtpMinutes } = await getDocumentSettings(g, tx);
  const now = new Date();
  const otpExpiresAt = new Date(now.getTime() + gatePassOtpMinutes * 60_000);
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "gate_pass" });
  const id = uuidv7();
  const otp = newOtp();
  await tx.insert(gatePass).values({
    id,
    garageId: g,
    deliveryId: d.id,
    number,
    receiverName: input.receiverName.trim(),
    receiverPhone: input.receiverPhone,
    relation: input.relation,
    idProofType: input.idProofType ?? null,
    idProofLast4: input.idProofLast4 ?? null,
    odometerOut: input.odometerOut,
    remarks: input.remarks?.trim() || null,
    scanToken: newScanToken(),
    otpHash: hashOtp(id, otp),
    otpExpiresAt,
    otpAttempts: 0,
    issuedBy: ctx.user.id,
  });
  await tx.update(delivery).set({ status: "gate_pass_issued", updatedAt: sql`now()` }).where(eq(delivery.id, d.id));
  const who = `${input.receiverName.trim()} (${RELATION_LABELS[input.relation].toLowerCase()})`;
  await addJobEvent(tx, ctx, jobRow.id, "gate_pass_issued", `Gate pass ${number} issued to ${who}${revoked.length ? `; replaces ${revoked.join(", ")}` : ""}`, {
    gatePassId: id,
    revoked,
  });
  await logActivity(tx, ctx, { action: "create", entityType: "gate_pass", entityId: id, summary: `Issued ${number} for ${jobRow.jobNumber} to ${who}` });
  return { id, number, otp, receiverPhone: input.receiverPhone, otpExpiresAt, revoked };
}

export type GateOutcome =
  | { released: true; number: string; jobId: string; jobNumber: string; method: "scan" | "otp" }
  | { released: false; reason: "not_found" | "revoked" | "used" | "expired" | "locked" | "mismatch" | "not_ready" | "unpaid"; message: string; attemptsLeft?: number };

const refuse = (reason: Exclude<GateOutcome, { released: true }>["reason"], message: string, attemptsLeft?: number): GateOutcome => ({ released: false, reason, message, attemptsLeft });

/**
 * Release at the gate on a matching scan token or OTP. A mismatch is returned (not thrown) so
 * the attempt counter commits with the transaction. Success closes the visit: pass verified,
 * delivery delivered, job card delivered, job delivered (closedAt).
 */
export async function verifyAtGate(tx: Tx, ctx: ServiceActor, input: { token: string } | { gatePassId: string; otp: string }): Promise<GateOutcome> {
  const g = ctx.garage.id;
  const byToken = "token" in input;
  const [ref] = await tx
    .select({ id: gatePass.id, jobId: delivery.jobId })
    .from(gatePass)
    .innerJoin(delivery, eq(delivery.id, gatePass.deliveryId))
    .where(and(eq(gatePass.garageId, g), byToken ? eq(gatePass.scanToken, input.token) : eq(gatePass.id, input.gatePassId)));
  if (!ref) return refuse("not_found", byToken ? "This QR code doesn't match a gate pass at this garage." : "Gate pass not found.");

  const jobRow = await lockJob(tx, ctx, ref.jobId);
  const d = await findDeliveryForUpdate(tx, g, jobRow.id);
  const [pass] = await tx
    .select()
    .from(gatePass)
    .where(and(eq(gatePass.id, ref.id), eq(gatePass.garageId, g)))
    .for("update");
  if (!d || !pass) return refuse("not_found", "Gate pass not found.");
  if (pass.verifiedAt) return refuse("used", `${pass.number} was already used${d.deliveredAt ? ` on ${formatDateTime(d.deliveredAt)}` : ""}.`);
  if (pass.revokedAt) return refuse("revoked", `${pass.number} was cancelled. Ask the service desk for the current gate pass.`);
  if (jobRow.stage !== "ready_for_delivery") return refuse("not_ready", `${jobRow.jobNumber} isn't ready for delivery.`);

  if (!byToken) {
    if (pass.otpAttempts >= MAX_OTP_ATTEMPTS) return refuse("locked", `Too many wrong OTPs for ${pass.number}. The service desk must issue a new gate pass.`);
    if (pass.otpExpiresAt.getTime() <= Date.now()) return refuse("expired", `The OTP for ${pass.number} has expired. Scan the printed QR or issue a new gate pass.`);
    if (!otpMatches(pass.id, input.otp, pass.otpHash)) {
      const attempts = pass.otpAttempts + 1;
      await tx.update(gatePass).set({ otpAttempts: attempts, updatedAt: sql`now()` }).where(and(eq(gatePass.id, pass.id), eq(gatePass.garageId, ctx.garage.id)));
      const left = Math.max(MAX_OTP_ATTEMPTS - attempts, 0);
      await addJobEvent(tx, ctx, jobRow.id, "gate_otp_failed", `Wrong OTP at the gate for ${pass.number} (${attempts} of ${MAX_OTP_ATTEMPTS})`, { gatePassId: pass.id });
      await logActivity(tx, ctx, { action: "reject", entityType: "gate_pass", entityId: pass.id, summary: `Wrong OTP for ${pass.number} (${attempts} of ${MAX_OTP_ATTEMPTS})` });
      return left === 0
        ? refuse("locked", `Wrong OTP. ${pass.number} is now locked; the service desk must issue a new gate pass.`, 0)
        : refuse("mismatch", `Wrong OTP. ${left} ${left === 1 ? "attempt" : "attempts"} left.`, left);
    }
  }

  // The bill could have been voided after the pass was issued.
  if (await lockedBillHold(tx, g, jobRow.id)) return refuse("unpaid", `The bill for ${jobRow.jobNumber} isn't settled. Send the customer back to the service desk.`);

  const method = byToken ? "scan" : "otp";
  await tx
    .update(gatePass)
    .set({ verifiedAt: sql`now()`, verifiedMethod: method, verifiedBy: ctx.user.id, updatedAt: sql`now()` })
    .where(and(eq(gatePass.id, pass.id), eq(gatePass.garageId, ctx.garage.id)));
  await tx
    .update(delivery)
    .set({ status: "delivered", deliveredAt: sql`now()`, deliveredBy: ctx.user.id, updatedAt: sql`now()` })
    .where(eq(delivery.id, d.id));
  await tx
    .update(workOrder)
    .set({ status: "delivered", updatedAt: sql`now()` })
    .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, jobRow.id), eq(workOrder.status, "completed")));
  await setJobStage(tx, ctx, jobRow, "delivered", `Delivered to ${pass.receiverName} at the gate (${method === "scan" ? "QR scan" : "OTP"}, ${pass.number})`);
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "gate_pass",
    entityId: pass.id,
    summary: `Released ${jobRow.jobNumber} on ${pass.number} by ${method === "scan" ? "QR scan" : "OTP"}`,
    after: { method },
  });
  await notify(tx, ctx, {
    event: "vehicle_delivered",
    module: "completed",
    branchId: jobRow.branchId,
    title: `Vehicle delivered: ${jobRow.jobNumber}`,
    body: `To ${pass.receiverName} at the gate (${method === "scan" ? "QR scan" : "OTP"}, ${pass.number})`,
    entityType: "job",
    entityId: jobRow.id,
  });
  return { released: true, number: pass.number, jobId: jobRow.id, jobNumber: jobRow.jobNumber, method };
}

/** RWR from the delivery screen, allowed until the gate pass is issued. */
export async function returnWithoutRepairAtDelivery(tx: Tx, ctx: ServiceActor, jobId: string, input: { reason: RwrReason; note?: string | null }) {
  const g = ctx.garage.id;
  const jobRow = await lockJob(tx, ctx, jobId);
  if (jobRow.stage !== "ready_for_delivery") throw new DeliveryError(`${jobRow.jobNumber} isn't waiting for delivery; it can't be returned from here.`);
  const d = await findDeliveryForUpdate(tx, g, jobId);
  if (d?.status === "gate_pass_issued") throw new DeliveryError(`A gate pass is issued for ${jobRow.jobNumber}. It can't be returned without repair now.`);
  let revoked: string[] = [];
  if (d) {
    revoked = await revokeActivePasses(tx, g, d.id);
    if (d.status !== "ready") await tx.update(delivery).set({ status: "ready", updatedAt: sql`now()` }).where(eq(delivery.id, d.id));
    if (revoked.length) {
      await addJobEvent(tx, ctx, jobId, "gate_pass_revoked", `Gate pass ${revoked.join(", ")} cancelled: return without repair`, { revoked });
      await logActivity(tx, ctx, { action: "void", entityType: "delivery", entityId: d.id, summary: `Cancelled ${revoked.join(", ")} on ${jobRow.jobNumber} (RWR)` });
    }
  }
  await returnWithoutRepair(tx, ctx, jobId, input);
  return { jobNumber: jobRow.jobNumber, revoked };
}

/**
 * Reopen the job card from delivery (Job Cards settings right), allowed until the gate pass is
 * issued: puts the delivery back to ready with the manual checks cleared, then reopens the sheet. The sheet
 * refuses while an invoice is issued (void it first); the whole change then rolls back.
 */
export async function reopenFromDelivery(tx: Tx, ctx: ServiceActor & { access: Access }, jobId: string, reason: string) {
  const g = ctx.garage.id;
  const jobRow = await lockJob(tx, ctx, jobId);
  if (jobRow.stage !== "ready_for_delivery") throw new DeliveryError(`${jobRow.jobNumber} isn't waiting for delivery.`);
  const d = await findDeliveryForUpdate(tx, g, jobId);
  if (d?.status === "gate_pass_issued") throw new DeliveryError(`A gate pass is issued for ${jobRow.jobNumber}. Its job card can't be reopened now.`);
  let revoked: string[] = [];
  if (d) {
    revoked = await revokeActivePasses(tx, g, d.id);
    await tx.update(delivery).set({ status: "ready", checklist: {}, updatedAt: sql`now()` }).where(eq(delivery.id, d.id));
    await addJobEvent(tx, ctx, jobId, "delivery_reset", `Delivery reset for reopening${revoked.length ? `; ${revoked.join(", ")} cancelled` : ""}`, { revoked });
    await logActivity(tx, ctx, { action: "update", entityType: "delivery", entityId: d.id, summary: `Reset delivery on ${jobRow.jobNumber} for reopening`, after: { revoked } });
  }
  const [wo] = await tx
    .select({ id: workOrder.id })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, jobId), eq(workOrder.status, "completed")))
    .orderBy(desc(workOrder.createdAt))
    .limit(1);
  if (!wo) throw new DeliveryError(`${jobRow.jobNumber} has no completed job card to reopen.`);
  const r = await reopenWorkOrder(tx, ctx, wo.id, reason);
  return { number: r.number, revoked };
}
