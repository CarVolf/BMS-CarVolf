import { describe, expect, it } from "vitest";
import { createVehicleSchema, displayStatus, vehicleSchema, vehicleTitle } from "@bms-carvolf/core/features/vehicles/schemas";
import { daysUntil, reminderTag, todayInIndia } from "@bms-carvolf/core/features/vehicles/reminders";
import { isQrToken, newQrToken } from "@bms-carvolf/core/features/vehicles/qr-token";

const base = { registrationNo: "rj14cb7781", make: "Maruti Suzuki", model: "Swift" };

describe("vehicleSchema", () => {
  it("formats the registration and turns blanks into undefined", () => {
    const v = vehicleSchema.parse({ ...base, variant: "", variantId: "", year: "", odometerKm: "", notes: "  " });
    expect(v.registrationNo).toBe("RJ14-CB-7781");
    expect(v.variant).toBeUndefined();
    expect(v.variantId).toBeUndefined();
    expect(v.year).toBeUndefined();
    expect(v.odometerKm).toBeUndefined();
    expect(v.notes).toBeUndefined();
  });

  it("parses numbers from text inputs", () => {
    const v = vehicleSchema.parse({ ...base, year: "2021", odometerKm: "42,310", nextServiceKm: "50000" });
    expect(v).toMatchObject({ year: 2021, odometerKm: 42310, nextServiceKm: 50000 });
  });

  it("rejects bad registration, year, VIN and odometer", () => {
    const r = vehicleSchema.safeParse({ ...base, registrationNo: "HELLO", year: "1890", vin: "ABC", odometerKm: "-5" });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["registrationNo", "year", "vin", "odometerKm"]));
  });

  it("normalises VIN and engine number to upper case", () => {
    const v = vehicleSchema.parse({ ...base, vin: "ma3ewdb1s00123456", engineNo: "k12mn1234" });
    expect(v.vin).toBe("MA3EWDB1S00123456");
    expect(v.engineNo).toBe("K12MN1234");
  });

  it("requires an owner on create", () => {
    expect(createVehicleSchema.safeParse(base).success).toBe(false);
    expect(createVehicleSchema.safeParse({ ...base, customerId: "0b6f6a52-6c43-4a8e-9b8f-1c2d3e4f5a6b" }).success).toBe(true);
  });
});

describe("display helpers", () => {
  it("joins make, model and variant", () => {
    expect(vehicleTitle({ make: "Hyundai", model: "Creta", variant: "SX(O) Diesel AT" })).toBe("Hyundai Creta SX(O) Diesel AT");
    expect(vehicleTitle({ make: "Tata", model: "Nexon", variant: null })).toBe("Tata Nexon");
  });

  it("derives status from open jobs first", () => {
    expect(displayStatus("active", 1)).toBe("in_workshop");
    expect(displayStatus("inactive", 1)).toBe("in_workshop");
    expect(displayStatus("active", 0)).toBe("active");
    expect(displayStatus("inactive", 0)).toBe("inactive");
  });
});

describe("reminderTag", () => {
  const today = "2027-01-10";
  it("labels expired, due soon, OK and missing dates", () => {
    expect(reminderTag("2027-01-09", today)).toMatchObject({ label: "Expired", color: "error" });
    expect(reminderTag("2027-01-10", today)).toMatchObject({ label: "Due Today", color: "warning" });
    expect(reminderTag("2027-01-11", today)).toMatchObject({ label: "Due in 1 day", color: "warning" });
    expect(reminderTag("2027-02-09", today)).toMatchObject({ label: "Due in 30 days", color: "warning" });
    expect(reminderTag("2027-02-10", today)).toMatchObject({ label: "OK", color: "success" });
    expect(reminderTag(null, today)).toMatchObject({ label: "Not Set", color: "neutral" });
  });

  it("counts calendar days across month and year ends", () => {
    expect(daysUntil("2027-03-01", "2027-02-28")).toBe(1);
    expect(daysUntil("2027-01-01", "2026-12-31")).toBe(1);
  });

  it("uses the date in India", () => {
    // 20:00 UTC on 31 Dec is already 1 Jan in IST.
    expect(todayInIndia(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01");
  });
});

describe("QR token", () => {
  it("is 22 base64url characters and unique", () => {
    const a = newQrToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(isQrToken(a)).toBe(true);
    expect(newQrToken()).not.toBe(a);
  });

  it("rejects malformed tokens", () => {
    expect(isQrToken("short")).toBe(false);
    expect(isQrToken("../../etc/passwd/xxxxxxxx")).toBe(false);
  });
});
