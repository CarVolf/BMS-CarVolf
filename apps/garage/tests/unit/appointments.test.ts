import { afterEach, describe, expect, it, vi } from "vitest";
import { appointmentSchema, canBecome, closedReason, istInstant, istParts, slotSchema, TIME_OPTIONS } from "@bms-carvolf/core/features/appointments/schemas";
import { DEFAULT_HOURS } from "@bms-carvolf/core/features/settings/settings-schemas";

afterEach(() => void vi.useRealTimers());

describe("appointment rules", () => {
  it("lets only a request be confirmed, and nothing change once closed", () => {
    expect(canBecome("requested", "confirmed")).toBe(true);
    expect(canBecome("requested", "checked_in")).toBe(false);
    expect(canBecome("confirmed", "declined")).toBe(false);
    for (const s of ["declined", "cancelled", "checked_in", "no_show"] as const) expect(canBecome(s, "confirmed")).toBe(false);
  });

  it("reads and writes India time", () => {
    expect(istInstant("2027-01-02", "10:00").toISOString()).toBe("2027-01-02T04:30:00.000Z");
    expect(istParts("2027-01-01T20:00:00Z")).toEqual({ date: "2027-01-02", time: "01:30" });
    expect(TIME_OPTIONS[0]).toEqual({ value: "07:00", label: "7:00 am" });
    expect(TIME_OPTIONS.at(-1)).toEqual({ value: "21:00", label: "9:00 pm" });
  });

  it("warns about a closed day, a holiday and a time outside hours", () => {
    expect(closedReason(DEFAULT_HOURS, [], "2027-01-03", "10:00")).toBe("Closed on Sundays.");
    expect(closedReason(DEFAULT_HOURS, [{ day: "2027-01-26", name: "Republic Day" }], "2027-01-26", "10:00")).toBe("Closed that day: Republic Day.");
    expect(closedReason(DEFAULT_HOURS, [], "2027-01-02", "19:00")).toContain("9:00 am to 7:00 pm");
    expect(closedReason(DEFAULT_HOURS, [], "2027-01-02", "10:00")).toBeNull();
  });

  it("refuses past and far-off times, and needs a mobile and the work", () => {
    vi.useFakeTimers({ now: new Date("2027-01-02T04:30:00Z") });
    expect(slotSchema.safeParse({ date: "2027-01-02", time: "10:00" }).success).toBe(false);
    expect(slotSchema.safeParse({ date: "2027-01-02", time: "10:30" }).success).toBe(true);
    expect(slotSchema.safeParse({ date: "2029-01-02", time: "10:30" }).success).toBe(false);
    const ok = { date: "2027-01-04", time: "10:30", name: "Anita", phone: "98290 12345", registrationNo: "", vehicleName: "", work: "Service", notes: "" };
    expect(appointmentSchema.parse(ok)).toMatchObject({ phone: "+919829012345", registrationNo: undefined });
    expect(appointmentSchema.safeParse({ ...ok, phone: "12345" }).success).toBe(false);
    expect(appointmentSchema.safeParse({ ...ok, work: " " }).success).toBe(false);
    expect(appointmentSchema.safeParse({ ...ok, registrationNo: "SWIFT" }).success).toBe(false);
  });
});
