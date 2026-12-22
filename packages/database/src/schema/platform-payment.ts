import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { platformPaymentPayer, platformPaymentPurpose, platformPaymentStatus } from "./enums";
import { money, pk, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { garage } from "./tenancy";

/**
 * Money owed to CarVolf itself: a garage's plan, a car owner's full service history, or anything a
 * Super Admin asks for. Not a garage's own takings (payment, in finance.ts).
 *
 * The payer sends UPI or a bank transfer straight to CarVolf's receiving account and enters the
 * reference; a Super Admin confirms it against the bank statement. A submitted reference is only a
 * claim: nothing is unlocked before `confirmed`.
 */
export const platformPayment = pgTable(
  "platform_payment",
  {
    id: pk(),
    /** Short code the payer puts in the transfer's note, e.g. CV7K2M9QXA. */
    code: text().notNull().unique(),
    /** Random key of the public payment page (/pay/[token]). */
    token: text().notNull().unique(),
    purpose: platformPaymentPurpose().notNull(),
    payerType: platformPaymentPayer().notNull(),
    /** Kept when a garage is erased, so CarVolf's record of money received stays whole. */
    garageId: uuid().references(() => garage.id, { onDelete: "set null" }),
    payerName: text().notNull(),
    payerPhone: text(),
    /** What it is for, as the payer reads it. */
    description: text().notNull(),
    amount: money().notNull(),
    /** What was bought, fixed when the payment was created (features/platform/payments/schemas.ts). */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: platformPaymentStatus().notNull().default("awaiting"),
    /** How the payer says they paid: upi or bank. */
    method: text(),
    /** UPI reference or bank UTR: capitals and digits only. */
    reference: text(),
    /** The receiving account when the reference was entered (account number masked); null if it no longer took this method. */
    paidTo: jsonb().$type<Record<string, unknown>>(),
    submittedAt: tstz(),
    reviewedAt: tstz(),
    reviewedBy: text().references(() => user.id, { onDelete: "set null" }),
    /** Why it was rejected; the payer sees it. */
    reviewNote: text(),
    /** The Super Admin or garage user who created it; null when a car owner did. */
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("platform_payment_status_idx").on(t.status, t.createdAt),
    index("platform_payment_garage_idx").on(t.garageId, t.createdAt),
    index("platform_payment_reference_idx").on(t.reference),
    // One transfer pays for one thing. Only confirmed rows: a wrong or made-up reference typed by
    // one payer must not stop the real one from entering theirs.
    uniqueIndex("platform_payment_confirmed_reference_uq").on(t.reference).where(sql`${t.status} = 'confirmed'`),
    check("platform_payment_amount_positive", sql`${t.amount} > 0`),
    check("platform_payment_reference_present", sql`${t.status} not in ('submitted', 'confirmed') or ${t.reference} is not null`),
  ],
);
