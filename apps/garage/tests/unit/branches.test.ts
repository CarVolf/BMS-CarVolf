import { describe, expect, it } from "vitest";
import { addressValue, bankSchema, baySchema, branchSchema, formatAddress, maskAccountNumber, maskBank, parseBranchDetails } from "@bms-carvolf/core/features/branches/schemas";
import { DEFAULT_HOURS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { daysLeft, parseGarageProfile } from "@bms-carvolf/core/features/garage-profile/schemas";

describe("bank masking", () => {
  it("shows only the last four digits", () => {
    expect(maskAccountNumber("50100123451234")).toBe("•••• 1234");
    expect(maskAccountNumber("5010 0123 4512 34")).toBe("•••• 1234");
    expect(maskAccountNumber("123")).toBe("••••");
    expect(maskAccountNumber(null)).toBe("");
  });
  it("masks the account number for the activity log", () => {
    expect(maskBank({ holder: "Shree Motors", bankName: undefined, accountNumber: "50100123451234", ifsc: "HDFC0001234" })).toEqual({
      holder: "Shree Motors",
      accountNumber: "•••• 1234",
      ifsc: "HDFC0001234",
    });
  });
  it("validates account number and IFSC", () => {
    expect(bankSchema.safeParse({ accountNumber: "12AB" }).success).toBe(false);
    expect(bankSchema.parse({ ifsc: "hdfc0001234" }).ifsc).toBe("HDFC0001234");
    expect(bankSchema.safeParse({ ifsc: "HDFC1001234" }).success).toBe(false);
  });
});

describe("branch details", () => {
  it("parses empty JSON to defaults", () => {
    const d = parseBranchDetails({});
    expect(d.hours).toEqual(DEFAULT_HOURS);
    expect(d.facilities).toEqual([]);
    expect(d.bank).toEqual({ holder: undefined, bankName: undefined, accountNumber: undefined, ifsc: undefined });
  });
  it("keeps facility and payment method names (checked against the console lists on save)", () => {
    const d = parseBranchDetails({ facilities: ["Car Wash", "Helipad", 7, ""], paymentMethods: ["UPI", "Crypto", null] });
    expect(d.facilities).toEqual(["Car Wash", "Helipad"]);
    expect(d.paymentMethods).toEqual(["UPI", "Crypto"]);
  });
  it("validates UPI IDs and codes", () => {
    const base = { name: "Tonk Road Workshop", code: "jpr-01", bank: {} };
    expect(branchSchema.parse({ ...base, upiId: "Shree@OKHDFCBANK" }).upiId).toBe("shree@okhdfcbank");
    expect(branchSchema.parse(base).code).toBe("JPR-01");
    expect(branchSchema.safeParse({ ...base, upiId: "not-a-upi" }).success).toBe(false);
  });
  it("formats an address from the location master", () => {
    const locations = { states: [{ id: "s1", name: "Rajasthan", code: "RJ", gstCode: "08" }], cities: [{ id: "c1", stateId: "s1", name: "Jaipur" }] };
    const a = addressValue({ addressLine1: "Plot 14, Tonk Road", stateId: "s1", cityId: "c1", pincode: "302018" });
    expect(formatAddress(a, locations)).toBe("Plot 14, Tonk Road, Jaipur, Rajasthan 302018");
  });
  it("bay order is a whole number", () => {
    expect(baySchema.safeParse({ name: "Lift 1", type: "hydraulic_lift", isActive: true, sortOrder: "2" }).success).toBe(true);
    expect(baySchema.safeParse({ name: "Lift 1", type: "hydraulic_lift", isActive: true, sortOrder: "1.5" }).success).toBe(false);
  });
});

describe("garage profile", () => {
  it("parses stored profile with defaults", () => {
    const p = parseGarageProfile({ services: ["AC Service", "Rocket Repair"], preferences: { onlineBookings: true } });
    expect(p.services).toEqual(["AC Service"]);
    expect(p.preferences).toEqual({ publicListing: true, onlineBookings: true, showPrices: false, whatsapp: true, pickDrop: false });
    expect(p.hours).toEqual(DEFAULT_HOURS);
  });
  it("counts days left, never negative", () => {
    const now = new Date(2026, 10, 13, 12);
    expect(daysLeft(new Date(2026, 10, 23, 12), now)).toBe(10);
    expect(daysLeft(new Date(2026, 0, 1), now)).toBe(0);
  });
});
