import { garageProfileSchema } from "@bms-carvolf/core/features/garage-profile/schemas";
import { describe, expect, it } from "vitest";
import {
  ALERT_EVENTS,
  DEFAULT_ALERT_SETTINGS,
  DEFAULT_DOCUMENT_SETTINGS,
  DEFAULT_HOURS,
  documentSettingsSchema,
  hoursSchema,
  parseAlertSettings,
  parseDocumentSettings,
  parseHours,
  taxRateSchema,
} from "@bms-carvolf/core/features/settings/settings-schemas";
import { numberingRows } from "@bms-carvolf/core/features/settings/numbering";

describe("document settings", () => {
  it("defaults to 15-day estimates and 30-minute gate pass OTPs", () => {
    expect(parseDocumentSettings(undefined)).toEqual(DEFAULT_DOCUMENT_SETTINGS);
    expect(DEFAULT_DOCUMENT_SETTINGS.estimateValidityDays).toBe(15);
    expect(DEFAULT_DOCUMENT_SETTINGS.gatePassOtpMinutes).toBe(30);
  });
  it("keeps valid fields and replaces bad ones with defaults", () => {
    const s = parseDocumentSettings({ estimateValidityDays: 7, gatePassOtpMinutes: -4, footerLine: "Thank you", junk: 1 });
    expect(s).toEqual({ ...DEFAULT_DOCUMENT_SETTINGS, estimateValidityDays: 7, footerLine: "Thank you" });
  });
  it("coerces form strings", () => {
    const r = documentSettingsSchema.safeParse({ ...DEFAULT_DOCUMENT_SETTINGS, estimateValidityDays: "21", gatePassOtpMinutes: "45" });
    expect(r.success && r.data.estimateValidityDays).toBe(21);
    expect(documentSettingsSchema.safeParse({ ...DEFAULT_DOCUMENT_SETTINGS, estimateValidityDays: "0" }).success).toBe(false);
  });
});

describe("alert settings", () => {
  it("covers every event with quiet hours off by default", () => {
    const s = parseAlertSettings(null);
    expect(Object.keys(s.events)).toEqual([...ALERT_EVENTS]);
    expect(s.quietHours).toEqual({ enabled: false, from: "22:00", to: "07:00" });
  });
  it("merges stored events per event", () => {
    const s = parseAlertSettings({ events: { low_stock: { email: false, whatsapp: true, sms: true, push: false }, estimate_sent: "bad" } });
    expect(s.events.low_stock).toEqual({ email: false, whatsapp: true, sms: true, push: false });
    expect(s.events.estimate_sent).toEqual(DEFAULT_ALERT_SETTINGS.events.estimate_sent);
  });
});

describe("business hours", () => {
  it("defaults to Monday–Saturday 09:00–19:00", () => {
    expect(DEFAULT_HOURS.mon).toEqual({ open: true, from: "09:00", to: "19:00" });
    expect(DEFAULT_HOURS.sun.open).toBe(false);
  });
  it("rejects closing before opening on an open day", () => {
    const bad = { ...DEFAULT_HOURS, mon: { open: true, from: "18:00", to: "09:00" } };
    expect(hoursSchema.safeParse(bad).success).toBe(false);
    expect(hoursSchema.safeParse({ ...bad, mon: { ...bad.mon, open: false } }).success).toBe(true);
  });
  it("fills missing days from defaults", () => {
    expect(parseHours({ sun: { open: true, from: "10:00", to: "14:00" } }).sun).toEqual({ open: true, from: "10:00", to: "14:00" });
    expect(parseHours({}).tue).toEqual(DEFAULT_HOURS.tue);
  });
});

describe("garage profile tax details", () => {
  const base = { name: "CarVolf Demo Garage", businessType: "independent", owner: {}, social: {}, preferences: { publicListing: true, onlineBookings: true, whatsapp: true, pickDrop: false } };
  it("normalises PAN and GSTIN, and treats blanks as none", () => {
    const r = garageProfileSchema.parse({ ...base, legalName: "Patil Auto Works Pvt Ltd", pan: "aaaca1234f", gstin: "" });
    expect(r.pan).toBe("AAACA1234F");
    expect(r.gstin).toBeUndefined();
    expect(r.legalName).toBe("Patil Auto Works Pvt Ltd");
  });
  it("refuses a malformed GSTIN", () => {
    expect(garageProfileSchema.safeParse({ ...base, gstin: "27ABC" }).success).toBe(false);
  });
});

describe("tax", () => {
  it("accepts only GST slabs", () => {
    expect(taxRateSchema.safeParse({ category: "Labour", hsnSac: "998714", rate: "1800", isDefault: true }).success).toBe(true);
    expect(taxRateSchema.safeParse({ category: "Labour", rate: "1500", isDefault: false }).success).toBe(false);
    expect(taxRateSchema.safeParse({ category: "Labour", hsnSac: "12", rate: "500", isDefault: false }).success).toBe(false);
  });
});

describe("numbering rows", () => {
  const now = new Date(2026, 10, 13);
  it("shows next numbers from counters, or 1", () => {
    const rows = numberingRows("CVG001", [{ kind: "invoice", period: "", nextValue: 419 }, { kind: "job", period: "", nextValue: 142 }], now);
    const by = Object.fromEntries(rows.map((r) => [r.kind, r]));
    expect(by.invoice!.nextNumber).toBe("INV-0419");
    expect(by.invoice!.prefix).toBe("INV");
    expect(by.job!.prefix).toBeNull();
    expect(by.job!.nextNumber).toBe("CVG001_0142");
    expect(by.gate_pass!.period).toBe("");
    expect(by.estimate!.next).toBe(1);
  });
  it("ignores counters from an older period", () => {
    const rows = numberingRows("CVG001", [{ kind: "invoice", period: "2025-26", nextValue: 900 }], now);
    expect(rows.find((r) => r.kind === "invoice")!.next).toBe(1);
  });
  it("lists the insurance claim series only for a garage with Insurance Claims", () => {
    const kinds = (modules?: Parameters<typeof numberingRows>[4]) => numberingRows("CVG001", [], now, undefined, modules).map((r) => r.kind);
    expect(kinds()).not.toContain("claim");
    expect(kinds(["estimates", "inventory"])).not.toContain("claim");
    expect(kinds(["claims"])).toHaveLength(kinds().length + 1);
    expect(numberingRows("CVG001", [], now, undefined, ["claims"]).find((r) => r.kind === "claim")).toMatchObject({ label: "Insurance Claim", nextNumber: "CLM-0001" });
  });
});
