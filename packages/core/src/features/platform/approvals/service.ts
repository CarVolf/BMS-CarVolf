import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { branch, changeRequestFile, city, garage, garageChangeRequest, garageSubscription, plan, state } from "@bms-carvolf/database/schema";
import type { DbOrTx, Tx } from "../../../server/db/types";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { PlatformContext } from "../../../server/auth/session";
import { fieldDef, sameValue, validateRequestedValue, type AddressValue, type PlanRequest } from "./schemas";
import type { BillingCycle } from "../../subscription/rules";

/*
 * Approve or reject a garage_change_request. Approval locks the request and the target row,
 * re-validates the requested value, applies it to the right table and closes the request,
 * all in the caller's transaction, with an entry in the garage's activity trail.
 */

/** Who is reviewing. Only the user and the console role are read. */
export type PlatformActor = Pick<PlatformContext, "user" | "platform">;

export class ApprovalError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "closed" | "stale" | "invalid" | "unsupported" | "target_missing",
  ) {
    super(message);
    this.name = "ApprovalError";
  }
}

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

/**
 * Hook for plan upgrade requests. The Garages console owns plan changes
 * (src/features/platform/subscriptions.ts); until it registers here, plan requests are
 * shown read-only and approving them is refused.
 */
export type PlanChanger = (tx: Tx, actor: PlatformActor, garageId: string, planId: string, cycle: BillingCycle) => Promise<unknown>;

/** The value the target holds right now; `exists` is false when the branch/garage is gone. */
export async function readCurrentValue(
  conn: DbOrTx,
  req: { garageId: string; entityType: string; entityId: string; field: string },
  lock = false,
): Promise<{ exists: boolean; value: unknown }> {
  const key = `${req.entityType}.${req.field}`;
  if (req.entityType === "garage") {
    if (req.entityId !== req.garageId) return { exists: false, value: null };
    const q = conn
      .select({ name: garage.name, gstin: garage.gstin })
      .from(garage)
      .where(and(eq(garage.id, req.garageId), isNull(garage.deletedAt)));
    const [row] = lock ? await q.for("update") : await q;
    if (!row) return { exists: false, value: null };
    if (key === "garage.name") return { exists: true, value: row.name };
    if (key === "garage.gstin") return { exists: true, value: row.gstin };
    return { exists: true, value: null };
  }
  if (req.entityType === "branch") {
    const q = conn
      .select({
        gstin: branch.gstin,
        addressLine1: branch.addressLine1,
        addressLine2: branch.addressLine2,
        stateId: branch.stateId,
        cityId: branch.cityId,
        pincode: branch.pincode,
      })
      .from(branch)
      .where(and(eq(branch.id, req.entityId), eq(branch.garageId, req.garageId), isNull(branch.deletedAt)));
    const [row] = lock ? await q.for("update") : await q;
    if (!row) return { exists: false, value: null };
    if (key === "branch.gstin") return { exists: true, value: row.gstin };
    if (key === "branch.address") {
      const { addressLine1, addressLine2, stateId, cityId, pincode } = row;
      return { exists: true, value: { addressLine1, addressLine2, stateId, cityId, pincode } };
    }
    return { exists: true, value: null };
  }
  if (key === "subscription.plan") {
    const q = conn
      .select({ planId: garageSubscription.planId, cycle: garageSubscription.cycle })
      .from(garageSubscription)
      .where(and(eq(garageSubscription.garageId, req.garageId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])));
    const [row] = lock ? await q.for("update") : await q;
    return { exists: true, value: row ? { planId: row.planId, cycle: row.cycle } : null };
  }
  return { exists: false, value: null };
}

/** Plan requests compare on the plan id only; a cycle-less request matches any cycle. */
export function currentMatchesFiled(entityType: string, field: string, live: unknown, filed: unknown): boolean {
  if (`${entityType}.${field}` === "subscription.plan") {
    const id = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" ? ((v as { planId?: string }).planId ?? null) : null);
    return id(live) === id(filed);
  }
  return sameValue(live, filed);
}

async function lockPending(tx: Tx, id: string) {
  // tenant-scope: console reviewer locks a request by id; it belongs to whichever garage filed it
  const [req] = await tx.select().from(garageChangeRequest).where(eq(garageChangeRequest.id, id)).for("update");
  if (!req) throw new ApprovalError("This request no longer exists.", "not_found");
  if (req.status !== "pending") throw new ApprovalError(`This request was already ${req.status}.`, "closed");
  return req;
}

async function checkAddress(tx: Tx, v: AddressValue) {
  if (v.stateId) {
    const [s] = await tx.select({ id: state.id }).from(state).where(eq(state.id, v.stateId));
    if (!s) throw new ApprovalError("The requested state is not in the location master.", "invalid");
  }
  if (v.cityId) {
    const [c] = await tx.select({ stateId: city.stateId }).from(city).where(eq(city.id, v.cityId));
    if (!c) throw new ApprovalError("The requested city is not in the location master.", "invalid");
    if (v.stateId && c.stateId !== v.stateId) throw new ApprovalError("The requested city is not in the requested state.", "invalid");
  }
}

export type ApproveOptions = { note?: string; acknowledgeStale?: boolean; changePlan?: PlanChanger | null };

export async function approveChangeRequest(tx: Tx, actor: PlatformActor, id: string, opts: ApproveOptions = {}) {
  const req = await lockPending(tx, id);
  const def = fieldDef(req.entityType, req.field);
  if (!def) throw new ApprovalError("CarVolf can't apply this kind of change from the console.", "unsupported");

  const checked = validateRequestedValue(req.entityType, req.field, req.requestedValue);
  if (!checked.ok) throw new ApprovalError(checked.message, "invalid");

  const live = await readCurrentValue(tx, req, true);
  if (!live.exists) throw new ApprovalError("The record this request changes no longer exists. Reject the request instead.", "target_missing");
  if (!currentMatchesFiled(req.entityType, req.field, live.value, req.currentValue) && !opts.acknowledgeStale) {
    throw new ApprovalError(`The ${def.label} changed after this request was filed. Review the current value and approve again to apply it anyway.`, "stale");
  }

  const value = checked.value;
  const key = `${req.entityType}.${req.field}`;
  let summaryTarget = "";
  if (key === "garage.name") {
    await tx.update(garage).set({ name: value as string }).where(eq(garage.id, req.garageId));
  } else if (key === "garage.gstin") {
    await tx.update(garage).set({ gstin: value as string | null }).where(eq(garage.id, req.garageId));
  } else if (key === "branch.gstin" || key === "branch.address") {
    if (key === "branch.address") await checkAddress(tx, value as AddressValue);
    const set = key === "branch.gstin" ? { gstin: value as string | null } : (value as AddressValue);
    const [b] = await tx
      .update(branch)
      .set(set)
      .where(and(eq(branch.id, req.entityId), eq(branch.garageId, req.garageId)))
      .returning({ name: branch.name });
    summaryTarget = b ? ` for branch ${b.name}` : "";
  } else if (key === "subscription.plan") {
    if (!opts.changePlan) throw new ApprovalError("Plan changes are made in Garages → Subscription.", "unsupported");
    const p = value as PlanRequest;
    const [target] = await tx.select({ id: plan.id, isActive: plan.isActive }).from(plan).where(eq(plan.id, p.planId));
    if (!target?.isActive) throw new ApprovalError("The requested plan is no longer offered.", "invalid");
    const cycle = p.cycle ?? ((live.value as { cycle?: BillingCycle } | null)?.cycle ?? "monthly");
    await opts.changePlan(tx, actor, req.garageId, p.planId, cycle);
  } else {
    throw new ApprovalError("CarVolf can't apply this kind of change from the console.", "unsupported");
  }

  const reviewedAt = new Date();
  // tenant-scope: request locked by id in lockPending; console acts on any garage
  await tx
    .update(garageChangeRequest)
    .set({ status: "approved", reviewedBy: actor.user.id, reviewedAt, reviewNote: opts.note ?? null })
    .where(eq(garageChangeRequest.id, id));
  await logPlatformActivity(tx, actor as PlatformContext, req.garageId, {
    action: "approve",
    entityType: "garage_change_request",
    entityId: id,
    summary: `CarVolf approved the ${def.label} change${summaryTarget}`,
    before: { [req.field]: live.value ?? null },
    after: { [req.field]: value ?? null },
  });
  return { garageId: req.garageId, entityType: req.entityType, entityId: req.entityId, field: req.field, value };
}

export async function rejectChangeRequest(tx: Tx, actor: PlatformActor, id: string, note: string) {
  const req = await lockPending(tx, id);
  const label = fieldDef(req.entityType, req.field)?.label ?? req.field;
  // tenant-scope: request locked by id in lockPending; console acts on any garage
  await tx
    .update(garageChangeRequest)
    .set({ status: "rejected", reviewedBy: actor.user.id, reviewedAt: new Date(), reviewNote: note })
    .where(eq(garageChangeRequest.id, id));
  await logPlatformActivity(tx, actor as PlatformContext, req.garageId, {
    action: "reject",
    entityType: "garage_change_request",
    entityId: id,
    summary: `CarVolf rejected the ${label} change: ${note}`,
    before: { [req.field]: req.currentValue ?? null },
    after: { [req.field]: req.requestedValue ?? null, reviewNote: note },
  });
  return { garageId: req.garageId };
}

export type DecisionFile = { fileName: string; contentType: string; bytes: Buffer };

/**
 * Keep the supporting file CarVolf attached to its decision. Call in the decision's transaction,
 * after approveChangeRequest or rejectChangeRequest, with a file the action has already checked.
 */
export async function attachDecisionFile(tx: Tx, actor: PlatformActor, id: string, file: DecisionFile) {
  // tenant-scope: console reviewer attaches to a request by id; garageId comes from that request
  const [req] = await tx.select({ garageId: garageChangeRequest.garageId }).from(garageChangeRequest).where(eq(garageChangeRequest.id, id));
  if (!req) throw new ApprovalError("This request no longer exists.", "not_found");
  await tx.insert(changeRequestFile).values({
    requestId: id,
    garageId: req.garageId,
    fileName: file.fileName,
    contentType: file.contentType,
    size: file.bytes.length,
    data: file.bytes,
    uploadedBy: actor.user.id,
  });
  await logPlatformActivity(tx, actor as PlatformContext, req.garageId, {
    action: "update",
    entityType: "garage_change_request",
    entityId: id,
    summary: `CarVolf attached ${file.fileName} to its decision`,
    after: { fileName: file.fileName, contentType: file.contentType, size: file.bytes.length },
  });
}
