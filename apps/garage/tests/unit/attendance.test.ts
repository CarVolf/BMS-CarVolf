import { describe, expect, it } from "vitest";
import { MODULE_KEYS, PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { buildNav } from "@bms-carvolf/config/navigation";
import { roleTemplate } from "@bms-carvolf/config/role-templates";
import { can, hasSelfAttendance, navModules } from "@bms-carvolf/authorization/access";
import {
  assess,
  atIST,
  dayIST,
  dayKind,
  distanceM,
  leaveDays,
  leaveUsed,
  minutesIST,
  monthDays,
  parseShift,
  shiftMonth,
  summarize,
  type Calendar,
  type DayRecord,
} from "@bms-carvolf/core/features/attendance/rules";
import { ATTENDANCE_DEFAULTS, attendanceSettingsSchema, newQrToken, parseAttendanceSettings } from "@bms-carvolf/core/features/attendance/settings";
import { leaveSchema, markSchema } from "@bms-carvolf/core/features/attendance/schemas";
import { attendanceTabs } from "@bms-carvolf/core/features/attendance/tabs";

const rules = ATTENDANCE_DEFAULTS;

describe("India time", () => {
  it("reads the calendar day and clock in IST", () => {
    const late = new Date("2026-12-01T20:00:00Z"); // 1:30 AM on 2 Dec in India
    expect(dayIST(late)).toBe("2026-12-02");
    expect(minutesIST(late)).toBe(90);
    expect(atIST("2026-12-01", "09:15").toISOString()).toBe("2026-12-01T03:45:00.000Z");
  });

  it("walks months", () => {
    expect(monthDays("2027-02")).toHaveLength(28);
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
});

describe("parseShift", () => {
  it("reads the staff record's free-text shift", () => {
    expect(parseShift("9:00 AM – 6:00 PM", rules)).toMatchObject({ start: 540, end: 1080, length: 540 });
    expect(parseShift("9 am-6 pm", rules)).toMatchObject({ start: 540, end: 1080 });
    expect(parseShift("10:30-19:30", rules)).toMatchObject({ start: 630, end: 1170 });
  });
  it("runs a night shift past midnight", () => {
    expect(parseShift("10 PM - 6 AM", rules)).toMatchObject({ start: 1320, end: 1800, length: 480 });
  });
  it("falls back to the garage default", () => {
    expect(parseShift(null, rules)).toMatchObject({ start: 540, end: 1080, label: "9:00 AM – 6:00 PM" });
    expect(parseShift("Morning", { ...rules, shiftStart: "08:00", shiftEnd: "17:00" })).toMatchObject({ start: 480, end: 1020 });
  });
});

describe("assess", () => {
  const shift = parseShift("9:00 AM - 6:00 PM", rules);
  const at = (t: string) => atIST("2026-12-01", t);

  it("is on time within the grace period", () => {
    expect(assess({ status: "present", checkIn: at("09:15"), checkOut: null }, shift, rules)).toEqual({ status: "present", lateMinutes: 0, overtimeMinutes: 0 });
  });
  it("counts late minutes from the shift start once past grace", () => {
    expect(assess({ status: "present", checkIn: at("09:16"), checkOut: null }, shift, rules).lateMinutes).toBe(16);
  });
  it("makes a short day a half day", () => {
    expect(assess({ status: "present", checkIn: at("09:00"), checkOut: at("13:00") }, shift, rules).status).toBe("half_day");
  });
  it("counts overtime beyond the shift once past the threshold", () => {
    expect(assess({ status: "present", checkIn: at("09:00"), checkOut: at("18:30") }, shift, rules).overtimeMinutes).toBe(0);
    expect(assess({ status: "present", checkIn: at("09:00"), checkOut: at("19:00") }, shift, rules).overtimeMinutes).toBe(60);
  });
  it("isn't late for a night shift checked into before midnight", () => {
    const night = parseShift("10 PM - 6 AM", rules);
    expect(assess({ status: "present", checkIn: at("21:55"), checkOut: null }, night, rules).lateMinutes).toBe(0);
    expect(assess({ status: "present", checkIn: atIST("2026-12-02", "00:10"), checkOut: null }, night, rules).lateMinutes).toBe(130);
  });
  it("leaves absent and leave days alone", () => {
    expect(assess({ status: "absent", checkIn: null, checkOut: null }, shift, rules)).toEqual({ status: "absent", lateMinutes: 0, overtimeMinutes: 0 });
  });
});

describe("register days", () => {
  // 1 Dec 2026 is a Tuesday; Sundays off; 25 Dec a holiday.
  const cal: Calendar = { today: "2026-12-10", weekOff: [0], holidays: new Map([["2026-12-25", "Christmas"]]) };
  const rec = (day: string, extra: Partial<DayRecord> = {}): DayRecord => ({ day, status: "present", checkIn: null, checkOut: null, lateMinutes: 0, overtimeMinutes: 0, leaveType: null, ...extra });

  it("derives week offs, holidays, absences and open days", () => {
    expect(dayKind(undefined, "2026-12-06", cal)).toBe("week_off");
    expect(dayKind(undefined, "2026-12-25", cal)).toBe("holiday");
    expect(dayKind(undefined, "2026-12-09", cal)).toBe("absent");
    expect(dayKind(undefined, "2026-12-10", cal)).toBe("open");
    expect(dayKind(undefined, "2026-12-02", cal, "2026-12-05")).toBe("not_employed");
  });
  it("shows late and overtime on present days", () => {
    expect(dayKind(rec("2026-12-01", { lateMinutes: 20 }), "2026-12-01", cal)).toBe("late");
    expect(dayKind(rec("2026-12-01", { lateMinutes: 20, overtimeMinutes: 45 }), "2026-12-01", cal)).toBe("overtime");
  });
  it("summarises a month up to today", () => {
    const days = monthDays("2026-12");
    const recs = new Map([
      ["2026-12-01", rec("2026-12-01", { lateMinutes: 25 })],
      ["2026-12-02", rec("2026-12-02", { status: "half_day" })],
      ["2026-12-03", rec("2026-12-03", { status: "leave", leaveType: "sick" })],
      ["2026-12-04", rec("2026-12-04", { overtimeMinutes: 60 })],
    ]);
    // Working days 1–10 Dec: 8 (Sunday 6 Dec off; 10 Dec is today and open).
    const s = summarize(recs, days, cal);
    expect(s).toMatchObject({ present: 2, late: 1, halfDay: 1, leave: 1, absent: 4, overtimeMinutes: 60 });
    expect(s.percent).toBe(Math.round((2.5 / 8) * 100));
  });
});

describe("leave", () => {
  const cal = { weekOff: [0], holidays: new Map([["2026-12-25", "Christmas"]]) };
  it("counts working days only", () => {
    expect(leaveDays("2026-12-24", "2026-12-28", false, cal)).toBe(3); // 24, 26, 28 (25 holiday, 27 Sunday)
    expect(leaveDays("2026-12-27", "2026-12-27", false, cal)).toBe(0);
    expect(leaveDays("2026-12-28", "2026-12-28", true, cal)).toBe(0.5);
  });
  it("tallies used leave from recorded days", () => {
    expect(leaveUsed([{ status: "leave", leaveType: "casual" }, { status: "half_day", leaveType: "casual" }, { status: "present", leaveType: null }])).toMatchObject({ casual: 1.5, sick: 0 });
  });
  it("validates requests", () => {
    const base = { type: "casual", fromDay: "2026-12-10", toDay: "2026-12-11", halfDay: false, reason: "Family function" };
    expect(leaveSchema.safeParse(base).success).toBe(true);
    expect(leaveSchema.safeParse({ ...base, toDay: "2026-12-09" }).success).toBe(false);
    expect(leaveSchema.safeParse({ ...base, halfDay: true }).success).toBe(false);
    expect(leaveSchema.safeParse({ ...base, toDay: "2027-01-02" }).success).toBe(false);
  });
});

describe("marking", () => {
  it("needs a check-in time for present days and a type for leave", () => {
    const base = { staffId: "0190f3a0-0000-7000-8000-000000000001", day: "2026-12-01" };
    expect(markSchema.safeParse({ ...base, status: "present", checkIn: "" }).success).toBe(false);
    expect(markSchema.safeParse({ ...base, status: "present", checkIn: "09:00" }).success).toBe(true);
    expect(markSchema.safeParse({ ...base, status: "leave" }).success).toBe(false);
    expect(markSchema.safeParse({ ...base, status: "absent" }).success).toBe(true);
  });
});

describe("settings", () => {
  it("falls back field by field", () => {
    const s = parseAttendanceSettings({ graceMinutes: 5, radiusM: "nope", qrToken: "ABCD2345", weekOff: [0, 6] });
    expect(s).toMatchObject({ graceMinutes: 5, radiusM: 200, qrToken: "ABCD2345", weekOff: [0, 6] });
    expect(parseAttendanceSettings(null)).toEqual(ATTENDANCE_DEFAULTS);
  });
  it("needs a garage location before requiring it", () => {
    const { qrToken: _, ...input } = ATTENDANCE_DEFAULTS;
    void _;
    expect(attendanceSettingsSchema.safeParse({ ...input, requireLocation: true }).success).toBe(false);
    expect(attendanceSettingsSchema.safeParse({ ...input, requireLocation: true, latitude: 18.5598, longitude: 73.7797 }).success).toBe(true);
  });
  it("makes 8-character codes without look-alikes", () => {
    const code = newQrToken();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
  it("measures distance in metres", () => {
    expect(distanceM(18.5598, 73.7797, 18.5598, 73.7797)).toBe(0);
    const d = distanceM(18.5598, 73.7797, 18.5607, 73.7797); // ~100 m north
    expect(d).toBeGreaterThan(90);
    expect(d).toBeLessThan(110);
  });
});

describe("attendance access", () => {
  const tech = { modules: MODULE_KEYS, permissions: roleTemplate("technician")!.permissions };
  const manager = { modules: MODULE_KEYS, permissions: roleTemplate("manager")!.permissions };

  it("isn't in any plan by default except Enterprise (every module)", () => {
    expect(PLAN_MODULE_DEFAULTS.free).not.toContain("attendance");
    expect(PLAN_MODULE_DEFAULTS.professional).not.toContain("attendance");
    expect(PLAN_MODULE_DEFAULTS.business).not.toContain("attendance");
  });
  it("gives managers the board but not the settings", () => {
    expect(can(manager, "attendance", "edit")).toBe(true);
    expect(can(manager, "attendance", "settings")).toBe(false);
    expect(attendanceTabs(manager).map((t) => t.label)).toEqual(["Today", "Monthly Register", "Staff Calendar", "Leave Requests", "My Attendance"]);
  });
  it("gives every role My Attendance when the garage has the module", () => {
    expect(can(tech, "attendance")).toBe(false);
    expect(hasSelfAttendance(tech)).toBe(true);
    expect(attendanceTabs(tech)).toEqual([{ href: "/attendance/me", label: "My Attendance" }]);
    const item = buildNav(navModules(tech), tech.modules).flatMap((g) => g.items).find((i) => i.key === "attendance");
    expect(item?.href).toBe("/attendance/me");
  });
  it("shows nothing when the garage doesn't have the module", () => {
    const without = { modules: MODULE_KEYS.filter((m) => m !== "attendance"), permissions: roleTemplate("garage_admin")!.permissions };
    expect(hasSelfAttendance(without)).toBe(false);
    expect(buildNav(navModules(without), without.modules).flatMap((g) => g.items).some((i) => i.key === "attendance")).toBe(false);
  });
});
