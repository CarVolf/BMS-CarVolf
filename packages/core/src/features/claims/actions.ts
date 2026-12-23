"use server";

import { eq } from "drizzle-orm";
import { vehicle } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { can } from "@bms-carvolf/authorization/access";
import type { Right } from "@bms-carvolf/config/modules";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { GONE_RESULT, isUuid } from "../../lib/validation";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { db } from "../../server/db";
import type { Tx } from "../../server/db/types";
import { emailJobUpdate } from "../../server/email/customer";
import { emailAfterResponse } from "../../server/email/later";
import { OWNER_CHANGED, OWNER_RIGHT_NEEDED, resolveParty, settleOwner } from "../jobs/party";
import { findOpenJob, JobError } from "../jobs/service";
import { OwnershipError } from "../vehicles/ownership";
import { claimStart, type ClaimStart } from "./queries";
import {
  CLAIM_STATUSES,
  claimDecisionSchema,
  claimDetailsSchema,
  claimReasonSchema,
  claimSurveySchema,
  isOpenClaim,
  newClaimSchema,
  type ClaimDecisionInput,
  type ClaimDetailsInput,
  type ClaimSurveyInput,
  type NewClaimFormInput,
  type OpenClaimStep,
} from "./schemas";
import { addClaim, ClaimError, moveClaim, recordDecision, reinspectClaim, removeClaim, startClaim, updateClaim } from "./service";

/* Claim rights: create opens one, edit changes it, records the survey and the insurer's decision and moves it, delete takes it off its job. */

const CHECK_FIELDS = "Check the highlighted fields.";

function known(err: unknown): ActionResult<never> {
  if (err instanceof OwnershipError) return { ok: false, message: err.message, fieldErrors: { vehicleId: ["Pick the vehicle again."] } };
  if (err instanceof ForbiddenError || err instanceof ClaimError || err instanceof JobError) return { ok: false, message: err.message };
  throw err;
}

/** Checks the right and the id, then runs one transaction; a broken rule comes back as its message. */
async function run<T>(right: Right, id: string, work: (tx: Tx, ctx: GarageContext) => Promise<T>, done: (r: T) => string): Promise<ActionResult<T>> {
  try {
    const ctx = await assertCan("claims", right);
    if (!isUuid(id)) return GONE_RESULT;
    const r = await db.transaction((tx) => work(tx, ctx));
    return { ok: true, data: r, message: done(r) };
  } catch (err) {
    return known(err);
  }
}

/** For New Claim, once a vehicle is picked: its policy, and an open body job the claim could go on. */
export async function claimStartAction(vehicleId: string): Promise<ActionResult<ClaimStart>> {
  try {
    const ctx = await assertCan("claims", "create");
    if (!isUuid(vehicleId)) return GONE_RESULT;
    return { ok: true, data: await claimStart(ctx, vehicleId) };
  } catch (err) {
    return known(err);
  }
}

type NewClaimResult = { id: string; number: string } | { openJob: { jobNumber: string } };

/** New Claim: the visit and its claim, at the branch the person is working in. */
export async function newClaimAction(input: NewClaimFormInput): Promise<ActionResult<NewClaimResult>> {
  try {
    const ctx = await assertCan("claims", "create");
    const parsed = newClaimSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
    const v = parsed.data;
    const party = v.party ?? "same_owner";
    if (party === "new_owner" && !can(ctx.access, "vehicles", "edit")) return { ok: false, message: OWNER_RIGHT_NEEDED };
    const [veh] = await db
      .select({ id: vehicle.id, customerId: vehicle.customerId })
      .from(vehicle)
      .where(liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, v.vehicleId)));
    if (!veh) return { ok: false, message: "This vehicle is no longer in your garage. Search again.", fieldErrors: { vehicleId: ["Find the vehicle again."] } };
    if (v.expectedOwnerId && v.expectedOwnerId !== veh.customerId) return OWNER_CHANGED;
    const who = await resolveParty(ctx.garage.id, veh.customerId, { ...v, party });
    if (!who.ok) return who;
    if (!v.allowSecondOpenJob) {
      // Friendly warning before the transaction; checkInVehicle checks again under a lock.
      const open = await findOpenJob(db, ctx.garage.id, veh.id);
      if (open) return { ok: true, data: { openJob: { jobNumber: open.jobNumber } } };
    }
    const r = await db.transaction(async (tx) => {
      await settleOwner(tx, ctx, veh, party, who.customerId);
      return startClaim(tx, ctx, {
        visit: {
          branchId: ctx.branch.id,
          customerId: who.customerId,
          broughtBy: who.broughtBy,
          vehicleId: veh.id,
          source: v.source,
          complaint: v.complaint,
          odometerIn: v.odometerIn,
          advisorStaffId: v.advisorStaffId ?? null,
          allowSecondOpenJob: v.allowSecondOpenJob,
        },
        claim: v,
      });
    });
    emailAfterResponse(() => emailJobUpdate(ctx.garage.id, "checked_in", { jobId: r.jobId }));
    return { ok: true, data: { id: r.id, number: r.number }, message: `Claim ${r.number} opened on ${r.jobNumber}.` };
  } catch (err) {
    return known(err);
  }
}

export async function addClaimAction(jobId: string, input: ClaimDetailsInput): Promise<ActionResult<{ id: string; number: string }>> {
  const parsed = claimDetailsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  return run("create", jobId, (tx, ctx) => addClaim(tx, ctx, jobId, parsed.data), (r) => `Claim ${r.number} opened.`);
}

export async function updateClaimAction(id: string, input: ClaimDetailsInput): Promise<ActionResult<{ number: string }>> {
  const parsed = claimDetailsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  // Blank means cleared: say so, since a field left out keeps what it has.
  return run("edit", id, (tx, ctx) => updateClaim(tx, ctx, id, { ...v, tpaId: v.tpaId ?? null, insurerClaimNo: v.insurerClaimNo ?? null }), (r) => `Claim ${r.number} saved.`);
}

export async function saveSurveyAction(id: string, input: ClaimSurveyInput): Promise<ActionResult<{ number: string }>> {
  const parsed = claimSurveySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  return run(
    "edit",
    id,
    (tx, ctx) => updateClaim(tx, ctx, id, { surveyorName: v.surveyorName ?? null, surveyorPhone: v.surveyorPhone ?? null, surveyOn: v.surveyOn ?? null, surveyNotes: v.surveyNotes ?? null }),
    (r) => `Survey saved on ${r.number}.`,
  );
}

export async function moveClaimAction(id: string, to: OpenClaimStep): Promise<ActionResult<{ number: string }>> {
  if (!isOpenClaim(to)) return { ok: false, message: "Choose one of the listed steps." };
  return run("edit", id, (tx, ctx) => moveClaim(tx, ctx, id, to), (r) => `${r.number} is now ${CLAIM_STATUSES[to].label}.`);
}

/** What the insurer approved, line by line. */
export async function recordDecisionAction(id: string, input: ClaimDecisionInput): Promise<ActionResult<{ number: string }>> {
  const parsed = claimDecisionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  return run("edit", id, (tx, ctx) => recordDecision(tx, ctx, id, parsed.data), (r) => `${r.number} is now ${CLAIM_STATUSES[r.status].label}.`);
}

export async function reinspectClaimAction(id: string): Promise<ActionResult<{ number: string }>> {
  return run("edit", id, (tx, ctx) => reinspectClaim(tx, ctx, id), (r) => `${r.number} is now Re-Inspection.`);
}

export async function removeClaimAction(id: string, reason: string): Promise<ActionResult<{ number: string; jobId: string }>> {
  const parsed = claimReasonSchema.safeParse(reason);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]!.message };
  return run("delete", id, (tx, ctx) => removeClaim(tx, ctx, id, parsed.data), (r) => `Claim ${r.number} removed.`);
}
