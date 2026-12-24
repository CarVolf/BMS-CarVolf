"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { garageChangeRequest, plan, platformPayment } from "@bms-carvolf/database/schema";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { logActivity } from "../../../server/audit";
import type { ActionResult } from "../../../lib/action";
import { formatINR } from "@bms-carvolf/utils/format";
import { CYCLE_LABELS, cycleRefusal, offersCycle, periodPrice } from "../../subscription/rules";
import { PLAN_REQUEST, type PlanRequestValue } from "../subscriptions";
import { acceptedMethods, type PlanPaymentDetails } from "./schemas";
import { insertPayment, NOT_ACCEPTING, PaymentError, receivingAccount } from "./service";

/**
 * Plan Details → Pay Now, for the garage's waiting plan request. The amount is the plan's price on
 * the server for one billing period. Pressing it again returns the same payment page; an unpaid
 * link for a plan the garage no longer wants is cancelled.
 */
export async function payForPlanRequest(): Promise<ActionResult<{ token: string }>> {
  let ctx;
  try {
    ctx = await assertCan("subscription", "settings");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  const garageId = ctx.garage.id;
  try {
    const token = await db.transaction(async (tx) => {
      if (!acceptedMethods(await receivingAccount(tx)).length) throw new PaymentError(NOT_ACCEPTING);
      // Locked, so two people pressing Pay Now get one payment, and the plan can't change meanwhile.
      const [request] = await tx
        .select({ id: garageChangeRequest.id, value: garageChangeRequest.requestedValue })
        .from(garageChangeRequest)
        .where(
          and(
            eq(garageChangeRequest.garageId, garageId),
            eq(garageChangeRequest.entityType, PLAN_REQUEST.entityType),
            eq(garageChangeRequest.field, PLAN_REQUEST.field),
            eq(garageChangeRequest.status, "pending"),
          ),
        )
        .for("update");
      if (!request) throw new PaymentError("No plan request is waiting for payment. Refresh the page.");
      const { planId, cycle } = request.value as PlanRequestValue;
      const [target] = await tx.select().from(plan).where(and(eq(plan.id, planId), eq(plan.isActive, true)));
      if (!target) throw new PaymentError("This plan is no longer available. Choose another plan.");
      if (!offersCycle(target, cycle)) throw new PaymentError(cycleRefusal(target.name, target));
      const amount = periodPrice(target, cycle);
      if (!amount) throw new PaymentError("CarVolf will contact you with the price of this plan.");

      const earlier = await tx
        .select()
        .from(platformPayment)
        .where(
          and(
            eq(platformPayment.garageId, garageId),
            eq(platformPayment.purpose, "plan"),
            sql`${platformPayment.details}->>'requestId' = ${request.id}`,
            inArray(platformPayment.status, ["awaiting", "submitted", "confirmed", "rejected"]),
          ),
        );
      if (earlier.some((p) => p.status === "submitted" || p.status === "confirmed")) throw new PaymentError("A payment was already sent for this request. CarVolf will contact you if anything is left to pay.");
      const same = earlier.find((p) => {
        const d = p.details as PlanPaymentDetails;
        return p.amount === amount && d.planId === planId && d.cycle === cycle;
      });
      if (same) return same.token;
      if (earlier.length) {
        await tx
          .update(platformPayment)
          .set({ status: "cancelled" })
          .where(and(eq(platformPayment.garageId, garageId), inArray(platformPayment.id, earlier.map((p) => p.id))));
      }
      const details: PlanPaymentDetails = { requestId: request.id, planId, planName: target.name, cycle };
      const made = await insertPayment(tx, {
        purpose: "plan",
        payerType: "garage",
        garageId,
        payerName: ctx.garage.name,
        // Plan prices include GST.
        description: `${target.name} plan, ${CYCLE_LABELS[cycle].toLowerCase()}, including GST`,
        amount,
        details,
        createdBy: ctx.user.id,
      });
      await logActivity(tx, ctx, {
        action: "create",
        entityType: "platform_payment",
        entityId: made.id,
        summary: `Started paying ${formatINR(amount / 100)} for ${target.name} (${CYCLE_LABELS[cycle].toLowerCase()})`,
        after: { ...details, amount },
      });
      return made.token;
    });
    return { ok: true, data: { token } };
  } catch (err) {
    if (err instanceof PaymentError) return { ok: false, message: err.message };
    throw err;
  }
}
