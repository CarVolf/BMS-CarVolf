"use server";

import { db } from "../../server/db";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { SubscriptionError, switchPlanFromGarage } from "../platform/subscriptions";
import { CYCLE_LABELS } from "./rules";
import { switchPlanSchema, type SwitchPlanInput } from "./schemas";

/** Owner's Switch Plan: applies a downgrade within limits now, otherwise files a request for CarVolf. */
export async function switchPlan(input: SwitchPlanInput): Promise<ActionResult<{ kind: "changed" | "requested" }>> {
  let ctx;
  try {
    ctx = await assertCan("subscription", "settings");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  const parsed = switchPlanSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose a plan and billing cycle.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { planId, cycle } = parsed.data;
  try {
    const r = await db.transaction((tx) => switchPlanFromGarage(tx, ctx, planId, cycle));
    return {
      ok: true,
      data: { kind: r.kind },
      message:
        r.kind === "changed"
          ? `You're now on ${r.planName} (${CYCLE_LABELS[cycle].toLowerCase()}).`
          : `Request sent for ${r.planName} (${CYCLE_LABELS[cycle].toLowerCase()}). Plan Details shows what happens next.`,
    };
  } catch (err) {
    if (err instanceof SubscriptionError) return { ok: false, message: err.message };
    throw err;
  }
}
