import { z } from "zod";
import { rupeesToPaise } from "../../../lib/money";
import { optionalIndianMobile, optionalText, indianMobile, requiredText } from "../../../lib/validation";
import { maskAccountNumber } from "../../branches/schemas";
import type { BillingCycle } from "../../subscription/rules";

/*
 * Payments to CarVolf: the account the money goes to, and the payments themselves. Payers send UPI
 * or a bank transfer straight to the account and enter the reference; a Super Admin confirms it.
 * No payment provider is involved. Pure: shared by forms, server code and tests.
 */

/** platform_setting key holding the account CarVolf is paid into. */
export const RECEIVING_ACCOUNT_KEY = "receiving_account";

const upper = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v.replace(/\s/g, "").toUpperCase() : undefined));

export const receivingAccountSchema = z
  .object({
    /** As on the bank account: UPI apps show it, and a bank transfer needs it. */
    payeeName: optionalText(120),
    upiId: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.string().regex(/^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,63}$/, "Enter a UPI ID like carvolf@hdfcbank.").optional()),
    bankName: optionalText(120),
    accountNumber: upper.pipe(z.string().regex(/^\d{9,18}$/, "Account number is 9 to 18 digits.").optional()),
    ifsc: upper.pipe(z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter an 11-character IFSC, e.g. HDFC0001234.").optional()),
  })
  .superRefine((v, ctx) => {
    const need = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const bank = Boolean(v.bankName || v.accountNumber || v.ifsc);
    if (bank && !v.accountNumber) need("accountNumber", "Enter the account number, or clear the other bank fields.");
    if (bank && !v.ifsc) need("ifsc", "Enter the IFSC, or clear the other bank fields.");
    if (bank && !v.bankName) need("bankName", "Enter the bank name, or clear the other bank fields.");
    if ((bank || v.upiId) && !v.payeeName) need("payeeName", "Enter the account holder's name.");
  });
export type ReceivingAccountInput = z.input<typeof receivingAccountSchema>;
export type ReceivingAccount = Partial<z.output<typeof receivingAccountSchema>>;

export const PAYMENT_METHODS = ["upi", "bank"] as const;
export type PlatformPaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PlatformPaymentMethod, string> = { upi: "UPI", bank: "Bank Transfer" };

/** Stored JSON → account; anything invalid reads as no account, so nobody is sent to a wrong one. */
export function parseReceivingAccount(value: unknown): ReceivingAccount {
  const r = receivingAccountSchema.safeParse(value && typeof value === "object" ? value : {});
  return r.success ? r.data : {};
}

/** The ways this account can be paid. None = CarVolf isn't taking payments yet. */
export function acceptedMethods(a: ReceivingAccount): PlatformPaymentMethod[] {
  return PAYMENT_METHODS.filter((m) => (m === "upi" ? Boolean(a.upiId) : Boolean(a.accountNumber && a.ifsc)));
}

/** For the activity log and payment records: account number masked. */
export function maskReceivingAccount(a: ReceivingAccount): ReceivingAccount {
  return { ...a, accountNumber: a.accountNumber ? maskAccountNumber(a.accountNumber) : undefined };
}

/** 14900 → "149.00", the amount format of a UPI link. */
export function paiseToDecimal(paise: number): string {
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

/** upi:// link that opens a UPI app (or fills it from the QR) with payee, amount and note set. */
export function upiLink(a: { upiId: string; payeeName?: string }, payment?: { amount: number; code: string }): string {
  const parts = [`pa=${encodeURIComponent(a.upiId).replace("%40", "@")}`, `pn=${encodeURIComponent(a.payeeName ?? "CarVolf")}`];
  if (payment) parts.push(`am=${paiseToDecimal(payment.amount)}`);
  parts.push("cu=INR");
  if (payment) parts.push(`tn=${encodeURIComponent(payment.code)}`);
  return `upi://pay?${parts.join("&")}`;
}

// ---------- The payment ----------

export const PAYMENT_STATUSES = ["submitted", "awaiting", "confirmed", "rejected", "cancelled"] as const;
export type PlatformPaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type PlatformPaymentPurpose = "plan" | "service_history" | "other";

/** What a plan payment bought. The change request can be edited in place afterwards, so this is fixed here. */
export type PlanPaymentDetails = { requestId: string; planId: string; planName: string; cycle: BillingCycle };
export type HistoryPaymentDetails = { registrationKey: string; registrationNo: string };

export function parsePaymentStatus(value: unknown): PlatformPaymentStatus | "all" {
  if (value === "all") return "all";
  return (PAYMENT_STATUSES as readonly unknown[]).includes(value) ? (value as PlatformPaymentStatus) : "submitted";
}

/** What the payer enters after paying. */
export const referenceSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS, "Choose how you paid."),
    reference: z.string().max(60, "Check the number.").transform((v) => v.replace(/[^A-Za-z0-9]/g, "").toUpperCase()),
  })
  .superRefine((v, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", path: ["reference"], message });
    if (v.method === "upi" && !/^\d{12}$/.test(v.reference)) bad("Enter the 12-digit UPI reference number (UTR) from your UPI app.");
    if (v.method === "bank" && !/^(?=.*\d)[A-Z0-9]{10,22}$/.test(v.reference)) bad("Enter the bank's UTR or reference number, 10 to 22 letters and digits.");
  });
export type ReferenceInput = z.input<typeof referenceSchema>;

/** A car owner buying the full service history. */
export const historyBuyerSchema = z.object({ name: requiredText("your name", 120), phone: indianMobile });
export type HistoryBuyerInput = z.input<typeof historyBuyerSchema>;

export const PAYER_TYPES = ["garage", "customer", "other"] as const;
export const PAYER_TYPE_LABELS: Record<(typeof PAYER_TYPES)[number], string> = { garage: "Garage", customer: "Customer", other: "Other" };

/** Super Admin → Request Payment. */
export const paymentRequestSchema = z
  .object({
    payerType: z.enum(PAYER_TYPES, "Choose who is paying."),
    garageId: z.uuid().optional().or(z.literal("").transform(() => undefined)),
    payerName: optionalText(120),
    payerPhone: optionalIndianMobile,
    description: requiredText("what the payment is for", 140),
    amount: z
      .string()
      .trim()
      .transform((v, ctx) => {
        const clean = v.replace(/[₹,\s]/g, "");
        const paise = /^\d{1,8}(\.\d{1,2})?$/.test(clean) ? rupeesToPaise(clean) : 0;
        if (paise < 100) {
          ctx.addIssue({ code: "custom", message: "Enter the amount in rupees, ₹1 or more, e.g. 2999 or 2999.50." });
          return z.NEVER;
        }
        return paise;
      }),
  })
  .superRefine((v, ctx) => {
    if (v.payerType === "garage" && !v.garageId) ctx.addIssue({ code: "custom", path: ["garageId"], message: "Choose the garage." });
    if (v.payerType !== "garage" && !v.payerName) ctx.addIssue({ code: "custom", path: ["payerName"], message: "Enter the payer's name." });
  });
export type PaymentRequestInput = z.input<typeof paymentRequestSchema>;

export const rejectPaymentSchema = z.object({ note: requiredText("why it is rejected", 300) });
export type RejectPaymentInput = z.input<typeof rejectPaymentSchema>;

/** Cheap shape check before touching the database on public pages. */
export function isPaymentToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{22,64}$/.test(value);
}
