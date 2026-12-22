"use server";

import { db } from "../../../server/db";
import { assertPlatform, ForbiddenError } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { approveSchema, rejectSchema, type ApproveInput, type RejectInput } from "./schemas";
import { changePlan, SubscriptionError } from "../subscriptions";
import { planRequestPaid } from "../payments/service";
import { approveChangeRequest, ApprovalError, attachDecisionFile, rejectChangeRequest, type DecisionFile, type PlanChanger } from "./service";
import { attachmentMatchesType, attachmentProblem, cleanFileName } from "../../../lib/attachments";
import { fitImageBytes, ImageContentError, ImageTooLargeError } from "@bms-carvolf/utils/image-fit-server";

function refused(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}


/** The optional supporting file from the dialog's FormData: null when none, a message when it's not acceptable. */
async function readDecisionFile(form: FormData | undefined): Promise<DecisionFile | null | string> {
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return null;
  const problem = attachmentProblem(file);
  if (problem) return problem;
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!attachmentMatchesType(bytes, file.type)) return "That file isn't a valid PDF or image of its type. Save it again and attach it.";
  const named = { fileName: cleanFileName(file.name), contentType: file.type };
  if (!file.type.startsWith("image/")) return { ...named, bytes };
  // An image is stored within the shared image limit; a PDF is kept exactly as sent.
  try {
    return { ...named, bytes: await fitImageBytes(bytes, file.type) };
  } catch (err) {
    if (err instanceof ImageContentError || err instanceof ImageTooLargeError) return err.message;
    throw err;
  }
}

/** `form` carries the optional supporting file ("file"). */
export async function approveChangeRequestAction(id: string, input: ApproveInput, form?: FormData): Promise<ActionResult<{ stale?: boolean }>> {
  let ctx;
  try {
    ctx = await assertPlatform("approvals");
  } catch (err) {
    return refused(err);
  }
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the note.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { note, acknowledgeStale } = parsed.data;
  const file = await readDecisionFile(form);
  if (typeof file === "string") return { ok: false, message: file, fieldErrors: { file: [file] } };
  // Plan upgrade requests go through the Garages console's changePlan (limits, trial carry-over).
  // A garage that paid for exactly this plan gets its full period, even if it is still on trial.
  const planChanger: PlanChanger = async (tx, _actor, garageId, planId, cycle) =>
    changePlan(tx, { kind: "platform", ctx }, garageId, planId, cycle, { note, requestId: id, paid: await planRequestPaid(tx, garageId, { requestId: id, planId, cycle }) });
  try {
    await db.transaction(async (tx) => {
      await approveChangeRequest(tx, ctx, id, { note, acknowledgeStale, changePlan: planChanger });
      if (file) await attachDecisionFile(tx, ctx, id, file);
    });
    return { ok: true, data: {}, message: "Change approved and applied." };
  } catch (err) {
    if (err instanceof ApprovalError) return { ok: false, message: err.message, ...(err.code === "stale" ? { fieldErrors: { stale: [err.message] } } : {}) };
    if (err instanceof SubscriptionError) return { ok: false, message: err.message };
    throw err;
  }
}

/** `form` carries the optional supporting file ("file"). */
export async function rejectChangeRequestAction(id: string, input: RejectInput, form?: FormData): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertPlatform("approvals");
  } catch (err) {
    return refused(err);
  }
  const parsed = rejectSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Enter why the change is rejected.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const file = await readDecisionFile(form);
  if (typeof file === "string") return { ok: false, message: file, fieldErrors: { file: [file] } };
  try {
    await db.transaction(async (tx) => {
      await rejectChangeRequest(tx, ctx, id, parsed.data.note);
      if (file) await attachDecisionFile(tx, ctx, id, file);
    });
    return { ok: true, data: undefined, message: "Change rejected. The current value stays." };
  } catch (err) {
    if (err instanceof ApprovalError) return { ok: false, message: err.message };
    throw err;
  }
}
