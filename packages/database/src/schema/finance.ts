import { sql } from "drizzle-orm";
import { boolean, check, date, index, jsonb, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { claimKind, claimStatus, invoiceKind, invoicePayer, invoiceStatus, lineKind, paymentMethod, paymentRecordStatus, paymentStatus } from "./enums";
import { idempotencyKey, money, pk, qty, rateBp, rowVersion, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { customer, vehicle } from "./crm";
import { part } from "./inventory";
import { insurer, insurerOffice, state } from "./platform";
import { job } from "./service";
import { branch, garage, garageService } from "./tenancy";

/*
 * Billing. An issued invoice is immutable: corrections are a void + reissue (or a credit
 * note later). Totals are stored, not recomputed, so documents never drift from what was sent.
 * GST: same state as the branch → CGST + SGST; different state → IGST.
 */

const garageId = () =>
  uuid()
    .notNull()
    .references(() => garage.id, { onDelete: "cascade" });

export const invoice = pgTable(
  "invoice",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    /** Null for counter sales. */
    jobId: uuid().references(() => job.id, { onDelete: "restrict" }),
    /** Whose vehicle or sale it is for. On an insurer's invoice this isn't who owes the money: see payer. */
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "restrict" }),
    /** Who owes it. Dues, payments and the release of a car all ask (features/invoices/dues.ts, features/delivery/release.ts). */
    payer: invoicePayer().notNull().default("customer"),
    insurerId: uuid().references(() => insurer.id, { onDelete: "restrict" }),
    insurerOfficeId: uuid().references(() => insurerOffice.id, { onDelete: "restrict" }),
    vehicleId: uuid().references(() => vehicle.id, { onDelete: "set null" }),
    /** Assigned on issue from the gap-free series; drafts have none. */
    number: text(), // INV-2026-0418 (tax invoice) / PM-… (payment memo)
    kind: invoiceKind().notNull().default("tax_invoice"),
    status: invoiceStatus().notNull().default("draft"),
    paymentStatus: paymentStatus().notNull().default("unpaid"),
    /** Indian financial year the number belongs to, e.g. "2026-27". */
    financialYear: text(),
    /** Snapshots taken at issue so the document stays as sent. */
    sellerGstin: text(),
    customerName: text().notNull(),
    customerGstin: text(),
    billingAddress: jsonb().$type<Record<string, string>>(),
    placeOfSupplyStateId: uuid().references(() => state.id, { onDelete: "restrict" }),
    isInterState: boolean().notNull().default(false),
    reverseCharge: boolean().notNull().default(false),
    subtotal: money().notNull().default(0),
    discount: money().notNull().default(0),
    taxableAmount: money().notNull().default(0),
    cgst: money().notNull().default(0),
    sgst: money().notNull().default(0),
    igst: money().notNull().default(0),
    roundOff: money().notNull().default(0),
    total: money().notNull().default(0),
    amountPaid: money().notNull().default(0),
    /** Let the vehicle go with the balance kept in Outstanding. */
    payLater: boolean().notNull().default(false),
    dueDate: date(),
    notes: text(),
    terms: text(),
    issuedAt: tstz(),
    issuedBy: text().references(() => user.id, { onDelete: "set null" }),
    voidedAt: tstz(),
    voidReason: text(),
    idempotencyKey: idempotencyKey(),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("invoice_garage_number_uq").on(t.garageId, t.number).where(sql`${t.number} is not null`),
    index("invoice_garage_payment_idx").on(t.garageId, t.paymentStatus, t.dueDate),
    index("invoice_garage_issued_idx").on(t.garageId, t.issuedAt),
    index("invoice_customer_idx").on(t.customerId, t.issuedAt),
    index("invoice_job_idx").on(t.jobId),
    // One open invoice per job and payer. Void ones stay as history.
    uniqueIndex("invoice_job_payer_open_uq").on(t.jobId, t.payer).where(sql`${t.status} in ('draft', 'issued')`),
    index("invoice_insurer_idx").on(t.insurerId),
    // Invoices list: the branch's documents by date (issue date, or created for drafts), newest first.
    index("invoice_garage_branch_doc_date_idx").on(t.garageId, t.branchId, sql`coalesce(${t.issuedAt}, ${t.createdAt})`, t.id),
    // Money still due (Outstanding, overdue alert, dashboard queue): a small slice of all invoices.
    index("invoice_garage_branch_open_due_idx")
      .on(t.garageId, t.branchId, t.dueDate)
      .where(sql`${t.status} = 'issued' and ${t.total} - ${t.amountPaid} > 0`),
    uniqueIndex("invoice_garage_idempotency_uq").on(t.garageId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    check("invoice_paid_le_total", sql`${t.amountPaid} <= ${t.total}`),
    check("invoice_payer_insurer", sql`(${t.payer} = 'insurer') = (${t.insurerId} is not null)`),
  ],
);

export const invoiceLine = pgTable(
  "invoice_line",
  {
    id: pk(),
    invoiceId: uuid()
      .notNull()
      .references(() => invoice.id, { onDelete: "cascade" }),
    kind: lineKind().notNull(),
    garageServiceId: uuid().references(() => garageService.id, { onDelete: "set null" }),
    partId: uuid().references(() => part.id, { onDelete: "set null" }),
    description: text().notNull(),
    hsnSac: text(),
    quantity: qty().notNull().default("1"),
    unit: text().notNull().default("nos"),
    unitPrice: money().notNull(),
    discount: money().notNull().default(0),
    taxableAmount: money().notNull(),
    taxRate: rateBp().notNull().default(0),
    cgst: money().notNull().default(0),
    sgst: money().notNull().default(0),
    igst: money().notNull().default(0),
    total: money().notNull(),
    sortOrder: smallint().notNull().default(0),
  },
  (t) => [index("invoice_line_invoice_idx").on(t.invoiceId), index("invoice_line_part_idx").on(t.partId)],
);

/** Money received. One payment can settle several invoices via allocations. */
export const payment = pgTable(
  "payment",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    /** Paid by a customer or by an insurer, never both (payment_one_payer). */
    customerId: uuid().references(() => customer.id, { onDelete: "restrict" }),
    insurerId: uuid().references(() => insurer.id, { onDelete: "restrict" }),
    receiptNumber: text().notNull(), // RCT-2026-0311
    method: paymentMethod().notNull(),
    amount: money().notNull(),
    /** UTR / cheque no. / card last 4. */
    reference: text(),
    status: paymentRecordStatus().notNull().default("received"),
    receivedAt: tstz().notNull().defaultNow(),
    receivedBy: text().references(() => user.id, { onDelete: "set null" }),
    note: text(),
    idempotencyKey: idempotencyKey(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("payment_garage_receipt_uq").on(t.garageId, t.receiptNumber),
    index("payment_garage_received_idx").on(t.garageId, t.receivedAt),
    index("payment_customer_idx").on(t.customerId),
    index("payment_insurer_idx").on(t.insurerId),
    uniqueIndex("payment_garage_idempotency_uq").on(t.garageId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    check("payment_amount_positive", sql`${t.amount} > 0`),
    check("payment_one_payer", sql`num_nonnulls(${t.customerId}, ${t.insurerId}) = 1`),
  ],
);

export const paymentAllocation = pgTable(
  "payment_allocation",
  {
    id: pk(),
    paymentId: uuid()
      .notNull()
      .references(() => payment.id, { onDelete: "cascade" }),
    invoiceId: uuid()
      .notNull()
      .references(() => invoice.id, { onDelete: "restrict" }),
    /** What the invoice is settled by. */
    amount: money().notNull(),
    /** The part of `amount` the payer held back as TDS, so the money received is amount − tds. */
    tds: money().notNull().default(0),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payment_allocation_uq").on(t.paymentId, t.invoiceId),
    index("payment_allocation_invoice_idx").on(t.invoiceId),
    check("payment_allocation_positive", sql`${t.amount} > 0`),
    check("payment_allocation_tds", sql`${t.tds} >= 0 and ${t.tds} <= ${t.amount}`),
  ],
);

// ---------- Insurance claims ----------

/** The insurance claim of a body shop job, one per job (features/claims). */
export const insuranceClaim = pgTable(
  "insurance_claim",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .unique()
      .references(() => job.id, { onDelete: "cascade" }),
    number: text().notNull(), // CLM-0001
    insurerId: uuid()
      .notNull()
      .references(() => insurer.id, { onDelete: "restrict" }),
    /** The claim handler, when the insurer uses one. */
    tpaId: uuid().references(() => insurer.id, { onDelete: "restrict" }),
    kind: claimKind().notNull(),
    status: claimStatus().notNull().default("intimated"),
    policyNo: text().notNull(),
    /** The insurer's own number for the claim, once they give one. */
    insurerClaimNo: text(),
    accidentOn: date().notNull(),
    surveyorName: text(),
    surveyorPhone: text(),
    surveyOn: date(),
    surveyNotes: text(),
    /** Compulsory excess: what the policy leaves to the customer whatever is approved. */
    excess: money().notNull().default(0),
    /** The insurer's latest decision: when it was recorded and by whom. Its amounts are in claim_line. */
    decidedAt: tstz(),
    decidedBy: text().references(() => user.id, { onDelete: "set null" }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("insurance_claim_garage_number_uq").on(t.garageId, t.number),
    index("insurance_claim_garage_status_idx").on(t.garageId, t.status, t.createdAt),
    index("insurance_claim_insurer_idx").on(t.insurerId),
    index("insurance_claim_tpa_idx").on(t.tpaId),
    check("insurance_claim_excess", sql`${t.excess} >= 0`),
  ],
);

/**
 * What the insurer approved for one estimate line, with the line as they saw it. Not tied to the
 * estimate line's row, which every save rewrites: `lineRef` finds it. The approval counts only while
 * the line's panel, action, quantity and amounts are still these.
 */
export const claimLine = pgTable(
  "claim_line",
  {
    id: pk(),
    garageId: garageId(),
    claimId: uuid()
      .notNull()
      .references(() => insuranceClaim.id, { onDelete: "cascade" }),
    lineRef: uuid().notNull(),
    description: text().notNull(),
    panel: text(),
    bodyAction: text(),
    quantity: qty().notNull(),
    unitPrice: money().notNull(),
    /** The line before GST, after its share of the discount: the most that can be approved. */
    taxableAmount: money().notNull(),
    /** Before GST. */
    approved: money().notNull(),
    note: text(),
    sortOrder: smallint().notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("claim_line_claim_ref_uq").on(t.claimId, t.lineRef),
    index("claim_line_garage_idx").on(t.garageId),
    check("claim_line_approved", sql`${t.approved} >= 0 and ${t.approved} <= ${t.taxableAmount}`),
  ],
);
