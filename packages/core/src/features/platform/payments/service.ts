import "server-only";
// tenant-scope-file: payments to CarVolf, keyed by the payment's own id or random token; garage reads filter by garageId in queries.ts
import { randomBytes, randomInt } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { platformPayment } from "@bms-carvolf/database/schema";
import type { DbOrTx, Tx } from "../../../server/db/types";
import type { PlatformContext } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import { formatINR } from "@bms-carvolf/utils/format";
import { readConsoleSetting } from "../console-settings/store";
import { acceptedMethods, maskReceivingAccount, parseReceivingAccount, RECEIVING_ACCOUNT_KEY, type PlatformPaymentMethod, type ReceivingAccount } from "./schemas";

/*
 * Rules for payments to CarVolf. awaiting → submitted (the payer entered a reference) → confirmed
 * or rejected (a Super Admin checked the bank statement); a rejected one can be submitted again.
 * Every change locks the row and runs in the caller's transaction.
 */

export class PaymentError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "PaymentError";
  }
}

/** Read fresh every time, never cached: an old account would send money to the wrong place. */
export async function receivingAccount(conn?: DbOrTx): Promise<ReceivingAccount> {
  return parseReceivingAccount(await readConsoleSetting(RECEIVING_ACCOUNT_KEY, conn));
}

export const NOT_ACCEPTING = "Online payment isn't available yet.";

// No 0/O or 1/I/L: payers retype this from the screen.
const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const newCode = () => `CV${Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("")}`;

type NewPayment = Omit<typeof platformPayment.$inferInsert, "id" | "code" | "token" | "status">;

export async function insertPayment(tx: DbOrTx, values: NewPayment): Promise<{ id: string; code: string; token: string }> {
  const [row] = await tx
    .insert(platformPayment)
    .values({ ...values, code: newCode(), token: randomBytes(24).toString("base64url") })
    .returning({ id: platformPayment.id, code: platformPayment.code, token: platformPayment.token });
  return row!;
}

const DUPLICATE = "This reference number is already used for another payment. Check it and enter it again.";

/** The payer's claim that they paid. The page's token is the only key. */
export async function submitReference(tx: Tx, token: string, input: { method: PlatformPaymentMethod; reference: string }): Promise<void> {
  const [row] = await tx.select({ id: platformPayment.id, status: platformPayment.status }).from(platformPayment).where(eq(platformPayment.token, token)).for("update");
  if (!row || row.status === "cancelled") throw new PaymentError("This payment link is no longer valid.");
  if (row.status === "submitted" || row.status === "confirmed") throw new PaymentError("A reference number was already sent for this payment. Refresh the page to see its status.");
  // Taken even if CarVolf has since changed or cleared its account: the money may already be sent.
  const account = await receivingAccount(tx);
  const paidTo = acceptedMethods(account).includes(input.method) ? maskReceivingAccount(account) : null;
  if (await confirmedElsewhere(tx, row.id, input.reference)) throw new PaymentError(DUPLICATE, "reference");
  await tx
    .update(platformPayment)
    .set({ status: "submitted", ...input, paidTo, submittedAt: new Date(), reviewedAt: null, reviewedBy: null, reviewNote: null })
    .where(eq(platformPayment.id, row.id));
}

async function confirmedElsewhere(tx: DbOrTx, id: string, reference: string): Promise<{ code: string } | undefined> {
  const [other] = await tx
    .select({ code: platformPayment.code })
    .from(platformPayment)
    .where(and(eq(platformPayment.reference, reference), eq(platformPayment.status, "confirmed"), ne(platformPayment.id, id)));
  return other;
}

/** Whether a confirmed payment covers this plan request, for the same plan and cycle. */
export async function planRequestPaid(tx: DbOrTx, garageId: string, want: { requestId: string; planId: string; cycle: string }): Promise<boolean> {
  const rows = await tx
    .select({ details: platformPayment.details })
    .from(platformPayment)
    .where(and(eq(platformPayment.garageId, garageId), eq(platformPayment.purpose, "plan"), eq(platformPayment.status, "confirmed"), sql`${platformPayment.details}->>'requestId' = ${want.requestId}`));
  return rows.some((r) => r.details.planId === want.planId && r.details.cycle === want.cycle);
}

async function lockPayment(tx: Tx, id: string) {
  const [row] = await tx.select().from(platformPayment).where(eq(platformPayment.id, id)).for("update");
  if (!row) throw new PaymentError("This payment no longer exists. Refresh the page.");
  return row;
}

const CHANGED: Record<string, string> = {
  awaiting: "The payer hasn't entered a reference number yet.",
  confirmed: "This payment is already confirmed.",
  rejected: "This payment is already rejected.",
  cancelled: "This payment was cancelled.",
  submitted: "The payer has entered a reference number. Confirm or reject it instead.",
};

/** Records that the money arrived. It never changes a plan: that stays with Pending Approvals. */
export async function confirmPayment(tx: Tx, ctx: PlatformContext, id: string) {
  const row = await lockPayment(tx, id);
  if (row.status !== "submitted") throw new PaymentError(CHANGED[row.status]!);
  const other = await confirmedElsewhere(tx, id, row.reference!);
  if (other) throw new PaymentError(`Reference ${row.reference} already confirmed payment ${other.code}. One transfer can't pay for both.`);
  await tx.update(platformPayment).set({ status: "confirmed", reviewedAt: new Date(), reviewedBy: ctx.user.id, reviewNote: null }).where(eq(platformPayment.id, id));
  await logPlatformActivity(tx, ctx, row.garageId, {
    action: "approve",
    entityType: "platform_payment",
    entityId: id,
    summary: `Confirmed ${formatINR(row.amount / 100)} received for ${row.description} (${row.code})`,
    before: { status: row.status },
    after: { status: "confirmed", amount: row.amount, method: row.method, reference: row.reference },
  });
  return row;
}

export async function rejectPayment(tx: Tx, ctx: PlatformContext, id: string, note: string) {
  const row = await lockPayment(tx, id);
  if (row.status !== "submitted") throw new PaymentError(CHANGED[row.status]!);
  await tx.update(platformPayment).set({ status: "rejected", reviewedAt: new Date(), reviewedBy: ctx.user.id, reviewNote: note }).where(eq(platformPayment.id, id));
  await logPlatformActivity(tx, ctx, row.garageId, {
    action: "reject",
    entityType: "platform_payment",
    entityId: id,
    summary: `Rejected payment ${row.code}: ${note}`,
    before: { status: row.status, reference: row.reference },
    after: { status: "rejected", reviewNote: note },
  });
  return row;
}

/** Closes a link nobody has paid on. */
export async function cancelPayment(tx: Tx, ctx: PlatformContext, id: string) {
  const row = await lockPayment(tx, id);
  if (row.status !== "awaiting" && row.status !== "rejected") throw new PaymentError(CHANGED[row.status]!);
  await tx.update(platformPayment).set({ status: "cancelled", reviewedAt: new Date(), reviewedBy: ctx.user.id }).where(eq(platformPayment.id, id));
  await logPlatformActivity(tx, ctx, row.garageId, {
    action: "status_change",
    entityType: "platform_payment",
    entityId: id,
    summary: `Cancelled payment link ${row.code}`,
    before: { status: row.status },
    after: { status: "cancelled" },
  });
  return row;
}
