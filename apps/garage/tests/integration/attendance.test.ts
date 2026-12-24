import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { addDays, dayIST, weekday } from "@bms-carvolf/core/features/attendance/rules";

/* Attendance actions: rights, self-service, the garage QR check, leave from request to register. */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const garageCtx = () => auth.ctx as { access: { modules: string[]; permissions: Record<string, string[]> } };
  return {
    ForbiddenError,
    assertGarage: async () => garageCtx(),
    assertCan: async (module: string, right: string) => {
      const c = garageCtx();
      if (!c.access.modules.includes(module) || !c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
      return c;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

describe.skipIf(!url)("attendance (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const ownerId = `att-o-${stamp}`;
  const techUserId = `att-t-${stamp}`;
  let garageId = "";
  let otherGarageId = "";
  let ownerStaff = "";
  let techStaff = "";
  let outsider = "";
  const today = dayIST(new Date());
  // Three working days in a row next week (Sunday is the week off): the leave takes the first two,
  // and the over-quota request asks for all three, so none of them may fall on a Sunday.
  let leaveFrom = addDays(today, 7);
  while ([0, 1, 2].some((n) => weekday(addDays(leaveFrom, n)) === 0 || addDays(leaveFrom, n).slice(0, 4) !== leaveFrom.slice(0, 4))) leaveFrom = addDays(leaveFrom, 1);
  const leaveTo = addDays(leaveFrom, 1);

  const ALL = ["view", "create", "edit", "delete", "export", "settings"];
  const ctx = (who: "owner" | "tech", opts: { modules?: string[] } = {}) => ({
    user: { id: who === "owner" ? ownerId : techUserId, name: who === "owner" ? "Owner" : "Ravi Technician", email: `${who}-${stamp}@example.test` },
    garage: { id: garageId, name: "Attendance Garage", code: `ATG${stamp}`, status: "active" },
    staff: { id: who === "owner" ? ownerStaff : techStaff, name: who, roleKey: null, roleName: who === "owner" ? "Garage Admin" : "Technician" },
    branch: { id: "x", name: "Main", code: "M" },
    access: { modules: opts.modules ?? ["attendance", "job_sheets"], permissions: who === "owner" ? { attendance: ALL } : { job_sheets: ["view", "edit"] } },
    support: false,
    supportGrant: null,
    platform: null,
  });
  const dayRow = async (staffId: string, day: string) =>
    (await db.select().from(schema.staffAttendance).where(and(eq(schema.staffAttendance.staffId, staffId), eq(schema.staffAttendance.day, day))))[0] ?? null;

  beforeAll(async () => {
    await db.insert(schema.user).values([
      { id: ownerId, name: "Owner", email: `owner-${stamp}@example.test` },
      { id: techUserId, name: "Ravi Technician", email: `tech-${stamp}@example.test` },
    ]);
    const [g] = await db.insert(schema.garage).values({ code: `ATG${stamp}`, name: "Attendance Garage", status: "active" }).returning();
    const [o] = await db.insert(schema.garage).values({ code: `ATO${stamp}`, name: "Other Garage", status: "active" }).returning();
    garageId = g!.id;
    otherGarageId = o!.id;
    const staffRows = await db
      .insert(schema.staff)
      .values([
        { garageId, userId: ownerId, employeeCode: `A${stamp}1`, name: "Owner", shift: "9:00 AM - 6:00 PM" },
        { garageId, userId: techUserId, employeeCode: `A${stamp}2`, name: "Ravi Technician", shift: "9:00 AM - 6:00 PM" },
        { garageId: otherGarageId, employeeCode: `O${stamp}1`, name: "Outsider" },
      ])
      .returning({ id: schema.staff.id });
    [ownerStaff, techStaff, outsider] = staffRows.map((r) => r.id) as [string, string, string];
    await db.insert(schema.garageSetting).values({ garageId, key: "attendance", value: { weekOff: [0], requireQr: true, qrToken: "ABCD2345", leaveQuota: { casual: 2, sick: 12, earned: 15 } } });
  });

  afterAll(async () => {
    for (const id of [garageId, otherGarageId].filter(Boolean)) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id));
      await db.delete(schema.garage).where(eq(schema.garage.id, id));
    }
    for (const id of [ownerId, techUserId]) await db.delete(schema.user).where(eq(schema.user.id, id));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("marks a day and works out lateness from the shift", async () => {
    auth.ctx = ctx("owner");
    const { markAttendance } = await import("@bms-carvolf/core/features/attendance/actions");
    const yesterday = addDays(today, -1);
    const r = await markAttendance({ staffId: techStaff, day: yesterday, status: "present", checkIn: "09:40", checkOut: "18:00" });
    expect(r.ok).toBe(true);
    expect(await dayRow(techStaff, yesterday)).toMatchObject({ status: "present", lateMinutes: 40, source: "manager", garageId });
  });

  it("won't mark a working day ahead, or someone from another garage", async () => {
    auth.ctx = ctx("owner");
    const { markAttendance } = await import("@bms-carvolf/core/features/attendance/actions");
    expect(await markAttendance({ staffId: techStaff, day: addDays(today, 2), status: "absent" })).toMatchObject({ ok: false });
    expect(await markAttendance({ staffId: outsider, day: today, status: "absent" })).toMatchObject({ ok: false, message: expect.stringMatching(/isn't in this garage/) });
    expect(await dayRow(outsider, today)).toBeNull();
  });

  it("keeps technicians off the board but lets them check themselves in with the garage code", async () => {
    auth.ctx = ctx("tech");
    const { checkInStaff, selfCheckIn, selfCheckOut } = await import("@bms-carvolf/core/features/attendance/actions");
    expect(await checkInStaff(techStaff)).toMatchObject({ ok: false });
    expect(await selfCheckIn({ code: "WRONG123" })).toMatchObject({ ok: false, fieldErrors: { code: [expect.any(String)] } });
    expect(await dayRow(techStaff, today)).toBeNull();
    expect(await selfCheckIn({ code: "ABCD2345" })).toMatchObject({ ok: true });
    expect(await dayRow(techStaff, today)).toMatchObject({ source: "self", qrVerified: true, status: "present" });
    expect(await selfCheckIn({ code: "ABCD2345" })).toMatchObject({ ok: false, message: expect.stringMatching(/already/) });
    expect(await selfCheckOut({ code: "ABCD2345" })).toMatchObject({ ok: true });
    expect((await dayRow(techStaff, today))?.checkOut).toBeInstanceOf(Date);
  });

  it("refuses self check-in where the garage doesn't have Attendance", async () => {
    auth.ctx = ctx("tech", { modules: ["job_sheets"] });
    const { selfCheckIn } = await import("@bms-carvolf/core/features/attendance/actions");
    expect(await selfCheckIn({ code: "ABCD2345" })).toMatchObject({ ok: false, message: expect.stringMatching(/isn't switched on/) });
  });

  it("takes leave from request to register and back", async () => {
    auth.ctx = ctx("tech");
    const { applyLeave, cancelLeave, decideLeave } = await import("@bms-carvolf/core/features/attendance/actions");
    // Quota is 2 casual days: three are refused, two are fine, and an overlapping request is refused.
    expect(await applyLeave({ type: "casual", fromDay: leaveFrom, toDay: addDays(leaveTo, 1), halfDay: false, reason: "Family function" })).toMatchObject({ ok: false });
    const applied = await applyLeave({ type: "casual", fromDay: leaveFrom, toDay: leaveTo, halfDay: false, reason: "Family function" });
    expect(applied.ok).toBe(true);
    const id = applied.ok ? applied.data.id : "";
    expect(await applyLeave({ type: "sick", fromDay: leaveTo, toDay: leaveTo, halfDay: false, reason: "Fever" })).toMatchObject({ ok: false, message: expect.stringMatching(/already covers/) });
    // A technician can't decide on leave, not even their own.
    expect(await decideLeave(id, "approved")).toMatchObject({ ok: false });

    auth.ctx = ctx("owner");
    expect(await decideLeave(id, "approved")).toMatchObject({ ok: true });
    expect(await dayRow(techStaff, leaveFrom)).toMatchObject({ status: "leave", leaveType: "casual", leaveRequestId: id, source: "leave" });
    expect(await dayRow(techStaff, leaveTo)).toMatchObject({ status: "leave" });

    auth.ctx = ctx("tech");
    expect(await cancelLeave(id)).toMatchObject({ ok: true });
    expect(await dayRow(techStaff, leaveFrom)).toBeNull();
    const [req] = await db.select().from(schema.leaveRequest).where(eq(schema.leaveRequest.id, id));
    expect(req?.status).toBe("cancelled");
  });

  it("writes every change to the activity log", async () => {
    const log = await db.select({ entityType: schema.activityLog.entityType, action: schema.activityLog.action }).from(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
    expect(log).toEqual(expect.arrayContaining([
      { entityType: "staff_attendance", action: "create" },
      { entityType: "staff_attendance", action: "update" },
      { entityType: "leave_request", action: "create" },
      { entityType: "leave_request", action: "approve" },
      { entityType: "leave_request", action: "status_change" },
    ]));
  });

  it("saves settings without dropping the QR code, and only with the settings right", async () => {
    auth.ctx = ctx("tech");
    const { saveAttendanceSettings, addHoliday } = await import("@bms-carvolf/core/features/attendance/actions");
    const { ATTENDANCE_DEFAULTS } = await import("@bms-carvolf/core/features/attendance/settings");
    const { qrToken: _, ...rules } = ATTENDANCE_DEFAULTS;
    void _;
    expect(await saveAttendanceSettings({ ...rules, graceMinutes: 10 })).toMatchObject({ ok: false });
    auth.ctx = ctx("owner");
    expect(await saveAttendanceSettings({ ...rules, graceMinutes: 10 })).toMatchObject({ ok: true });
    const [row] = await db.select().from(schema.garageSetting).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "attendance")));
    expect(row?.value).toMatchObject({ graceMinutes: 10, qrToken: "ABCD2345" });
    expect(await addHoliday({ day: `${today.slice(0, 4)}-12-25`, name: "Christmas" })).toMatchObject({ ok: true });
    expect(await addHoliday({ day: `${today.slice(0, 4)}-12-25`, name: "Christmas" })).toMatchObject({ ok: false });
  });
});
