import { describe, expect, it } from "vitest";
import {
  acceptedMethods,
  isPaymentToken,
  maskReceivingAccount,
  parseReceivingAccount,
  paymentRequestSchema,
  receivingAccountSchema,
  referenceSchema,
  upiLink,
} from "@bms-carvolf/core/features/platform/payments/schemas";

const bank = { payeeName: "CarVolf Technologies", bankName: "HDFC Bank", accountNumber: "5010 0123 451234", ifsc: "hdfc0001234" };

describe("receiving account", () => {
  it("takes UPI, a bank account or both, and nothing at all (payments off)", () => {
    expect(acceptedMethods(receivingAccountSchema.parse({ payeeName: "CarVolf", upiId: "carvolf@hdfcbank" }))).toEqual(["upi"]);
    expect(receivingAccountSchema.parse(bank)).toMatchObject({ accountNumber: "50100123451234", ifsc: "HDFC0001234" });
    expect(acceptedMethods(receivingAccountSchema.parse({ ...bank, upiId: "carvolf@hdfcbank" }))).toEqual(["upi", "bank"]);
    expect(acceptedMethods(receivingAccountSchema.parse({ payeeName: "", upiId: "", bankName: "", accountNumber: "", ifsc: "" }))).toEqual([]);
  });

  it("refuses half a bank account, a missing holder name and malformed values", () => {
    const paths = (v: unknown) => receivingAccountSchema.safeParse(v).error?.issues.map((i) => i.path[0]);
    expect(paths({ ...bank, ifsc: "" })).toEqual(["ifsc"]);
    expect(paths({ ...bank, payeeName: "" })).toEqual(["payeeName"]);
    expect(paths({ payeeName: "CarVolf", upiId: "carvolf" })).toEqual(["upiId"]);
    expect(paths({ payeeName: "CarVolf", upiId: "carvolf@hdfc&am=1" })).toEqual(["upiId"]);
  });

  it("reads anything invalid in storage as no account, and masks the number for the log", () => {
    expect(parseReceivingAccount({ upiId: "broken" })).toEqual({});
    expect(maskReceivingAccount(receivingAccountSchema.parse(bank)).accountNumber).toBe("•••• 1234");
  });
});

describe("payment details", () => {
  it("builds a UPI link with the exact amount and the payment code", () => {
    expect(upiLink({ upiId: "carvolf@hdfcbank", payeeName: "CarVolf & Co" }, { amount: 14_905, code: "CV23456789" })).toBe("upi://pay?pa=carvolf@hdfcbank&pn=CarVolf%20%26%20Co&am=149.05&cu=INR&tn=CV23456789");
  });

  it("checks the reference for the way it was paid", () => {
    expect(referenceSchema.parse({ method: "upi", reference: "4356 1234 5678" }).reference).toBe("435612345678");
    expect(referenceSchema.parse({ method: "bank", reference: "hdfcn52026122212" }).reference).toBe("HDFCN52026122212");
    expect(referenceSchema.safeParse({ method: "upi", reference: "12345" }).success).toBe(false);
    expect(referenceSchema.safeParse({ method: "bank", reference: "ALREADYPAID" }).success).toBe(false);
  });

  it("needs a garage or a payer name, and an amount of ₹1 or more", () => {
    const base = { payerType: "customer", payerName: "Ravi Sharma", description: "Consultation", amount: "1,499.50" };
    expect(paymentRequestSchema.parse(base).amount).toBe(1_499_50);
    for (const amount of ["0", "0.50", "-5", "1e5", "abc", ""]) expect(paymentRequestSchema.safeParse({ ...base, amount }).success, amount).toBe(false);
    expect(paymentRequestSchema.safeParse({ ...base, payerName: "" }).success).toBe(false);
    expect(paymentRequestSchema.safeParse({ ...base, payerType: "garage" }).success).toBe(false);
  });

  it("rejects malformed payment tokens", () => {
    expect(isPaymentToken("a".repeat(32))).toBe(true);
    expect(isPaymentToken("../../etc")).toBe(false);
  });
});
