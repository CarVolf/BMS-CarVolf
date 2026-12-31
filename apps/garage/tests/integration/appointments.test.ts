import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { AppointmentInput } from "@bms-carvolf/core/features/appointments/schemas";

/*
 * Appointments and customer registrations: status rules, the visit an appointment turns into (from
 * Check-In and from Create Job Card), who may see and change what, and a backup restore.
 */

const url = process.env.TEST_DATABASE_URL;
process.env.BACKUP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const auth = vi.hoisted(() => ({ ctx: null as unknown, rights: new Set<string>() }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      if (!auth.ctx || !auth.rights.has(`${module}.${right}`)) throw new ForbiddenError("You don't have permission to do that.");
      return auth.ctx;
    },
  };
});

const actions = await import("@bms-carvolf/core/features/appointments/actions");
const queries = await import("@bms-carvolf/core/features/appointments/queries");
const { istParts } = await import("@bms-carvolf/core/features/appointments/schemas");
const { checkIn } = await import("@bms-carvolf/core/features/check-in/actions");
const { createServiceOrder } = await import("@bms-carvolf/core/features/job-sheets/actions");
const { createBackup } = await import("@bms-carvolf/core/server/backup/create");
const { openBackupFor, restoreBackup } = await import("@bms-carvolf/core/server/backup/restore");

const DESK = ["appointments.create", "appointments.edit", "customers.create", "vehicles.create", "check_in.create", "job_sheets.create"];
const PARAMS = { page: 1, size: 25 };

describe.skipIf(!url)("appointments (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `apt-${stamp}`;
  type G = { id: string; branchId: string; otherBranchId: string; customerId: string; vehicleId: string; ctx: Record<string, unknown> };
  let a: G;
  let b: G;
  let n = 0;

  async function garage(prefix: string): Promise<G> {
    const code = `${prefix}${stamp}`;
    const [g] = await db.insert(schema.garage).values({ code, name: `${prefix} Garage` }).returning();
    const [b1, b2] = await db.insert(schema.branch).values([{ garageId: g!.id, code: "B1", name: "Main" }, { garageId: g!.id, code: "B2", name: "Second" }]).returning();
    const [c] = await db.insert(schema.customer).values({ garageId: g!.id, code: "CU-T1", name: "Rahul Sharma", phone: "+919820125533" }).returning();
    const [v] = await db.insert(schema.vehicle).values({ garageId: g!.id, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: "MH-12-CD-5678", registrationKey: "MH12CD5678", qrToken: `qr-${code}` }).returning();
    await db.insert(schema.vehicleOwnership).values({ garageId: g!.id, vehicleId: v!.id, customerId: c!.id });
    const branches = [{ id: b1!.id, name: "Main", code: "B1", isPrimary: true }, { id: b2!.id, name: "Second", code: "B2", isPrimary: false }];
    return {
      id: g!.id, branchId: b1!.id, otherBranchId: b2!.id, customerId: c!.id, vehicleId: v!.id,
      ctx: {
        user: { id: userId, name: "Front Desk", email: `${userId}@example.test` },
        garage: { id: g!.id, name: g!.name, code: g!.code, status: "active" },
        staff: { id: "00000000-0000-7000-8000-000000000000", name: "Front Desk", roleKey: null, roleName: "Front Desk" },
        branch: branches[0], branches, memberships: [], platform: null,
        access: { modules: ["appointments", "customers", "vehicles", "job_sheets", "check_in"], permissions: { vehicles: ["view", "create"] } },
      },
    };
  }

  const soon = (days = 2) => istParts(new Date(Date.now() + days * 864e5));
  const booking = (extra: Partial<AppointmentInput> = {}): AppointmentInput => ({ ...soon(), name: "Anita Verma", phone: "98290 12345", registrationNo: "MH 12 CD 5678", vehicleName: "Maruti Swift", work: "Periodic service", notes: "", ...extra });
  const book = async (extra?: Partial<AppointmentInput>) => {
    const r = await actions.createAppointment(booking(extra));
    if (!r.ok) throw new Error(r.message);
    return r.data.id;
  };
  /** A request as the customer app will write it. */
  const request = async (g: G, extra: Partial<typeof schema.appointment.$inferInsert> = {}) => {
    const at = new Date(Date.now() + 3 * 864e5);
    const [r] = await db.insert(schema.appointment).values({ garageId: g.id, branchId: g.branchId, bookedVia: "customer_app", contactName: "App Customer", contactPhone: "+919000000001", services: ["AC service"], requestedFor: at, scheduledFor: at, ...extra }).returning();
    return r!.id;
  };
  const row = async (id: string) => (await db.select().from(schema.appointment).where(eq(schema.appointment.id, id)))[0]!;
  const register = async (g: G, opts: { phone?: string; plate?: string; email?: string } = {}) => {
    const id = `acc-${stamp}-${++n}`;
    const phone = opts.phone ?? `+9170000${String(n).padStart(5, "0")}`;
    await db.insert(schema.customerAccount).values({ id, name: "Asha Verma", email: opts.email ?? `${id}@example.test`, phoneNumber: phone });
    const plate = opts.plate ?? `RJ 14 CB ${1000 + n}`;
    const [car] = await db.insert(schema.customerAccountVehicle).values({ customerAccountId: id, registrationNo: plate, registrationKey: plate.replace(/\W/g, ""), make: "Tata", model: "Nexon" }).returning();
    const [link] = await db.insert(schema.customerLink).values({ garageId: g.id, customerAccountId: id, accountVehicleId: car!.id }).returning();
    return { linkId: link!.id, accountId: id, phone };
  };
  const link = async (id: string) => (await db.select().from(schema.customerLink).where(eq(schema.customerLink.id, id)))[0]!;

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Front Desk", email: `${userId}@example.test` });
    a = await garage("APA");
    b = await garage("APB");
  });
  beforeEach(() => {
    auth.ctx = a.ctx;
    auth.rights = new Set(DESK);
  });
  afterAll(async () => {
    for (const g of [a, b]) {
      if (!g) continue;
      await db.delete(schema.appointment).where(eq(schema.appointment.garageId, g.id));
      await db.delete(schema.job).where(eq(schema.job.garageId, g.id));
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, g.id));
      await db.delete(schema.vehicleOwnership).where(eq(schema.vehicleOwnership.garageId, g.id));
      await db.delete(schema.vehicle).where(eq(schema.vehicle.garageId, g.id));
      await db.delete(schema.garage).where(eq(schema.garage.id, g.id));
    }
    for (let i = 1; i <= n; i++) await db.delete(schema.customerAccount).where(eq(schema.customerAccount.id, `acc-${stamp}-${i}`));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("books a caller who isn't a customer yet, confirmed at once, and refuses a past time", async () => {
    const id = await book();
    expect(await row(id)).toMatchObject({ status: "confirmed", bookedVia: "staff", contactPhone: "+919829012345", customerId: null });
    const late = await actions.createAppointment(booking(soon(-1)));
    expect(late).toMatchObject({ ok: false, fieldErrors: { time: [expect.stringContaining("passed")] } });
  });

  it("follows the status rules", async () => {
    const id = await request(a);
    const moved = soon(5);
    expect(await actions.rescheduleAppointment(id, moved)).toMatchObject({ ok: false });
    expect(await actions.confirmAppointment(id, moved)).toMatchObject({ ok: true });
    const r = await row(id);
    expect(istParts(r.scheduledFor)).toEqual(moved);
    expect(r.requestedFor).not.toEqual(r.scheduledFor);
    expect(await actions.declineAppointment(id, { reason: "Fully booked that day" })).toMatchObject({ ok: false });
    expect(await actions.markNoShow(id)).toMatchObject({ ok: false, message: expect.stringContaining("hasn't come") });
    expect(await actions.cancelAppointment(id, { reason: "" })).toMatchObject({ ok: false });
    expect(await actions.cancelAppointment(id, { reason: "Customer changed plans" })).toMatchObject({ ok: true });
    expect(await row(id)).toMatchObject({ status: "cancelled", closedReason: "Customer changed plans", closedBy: "staff" });
    expect(await actions.confirmAppointment(id, moved)).toMatchObject({ ok: false });
  });

  it("marks a no-show only after the time has passed", async () => {
    const id = await request(a, { status: "confirmed", scheduledFor: new Date(Date.now() - 36e5) });
    expect(await actions.markNoShow(id)).toMatchObject({ ok: true });
    expect((await row(id)).status).toBe("no_show");
  });

  it("turns into a visit from Check-In, once", async () => {
    const id = await book();
    const arrival = await queries.getArrival(a.id, a.branchId, id);
    expect(arrival?.vehicle?.id).toBe(a.vehicleId); // found by registration
    const input = { vehicleId: a.vehicleId, odometerIn: "45210", source: "walk_in" as const, complaint: arrival!.work, appointmentId: id };
    const r = await checkIn(input);
    if (!r.ok || "openJob" in r.data) throw new Error("check-in failed");
    expect(await row(id)).toMatchObject({ status: "checked_in", jobId: r.data.id, customerId: a.customerId, vehicleId: a.vehicleId });
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, r.data.id));
    expect(j!.source).toBe("appointment");
    // A second visit for the same booking is refused, and leaves no job behind.
    const before = await db.$count(schema.job, eq(schema.job.garageId, a.id));
    expect(await checkIn({ ...input, allowSecondOpenJob: true })).toMatchObject({ ok: false });
    expect(await db.$count(schema.job, eq(schema.job.garageId, a.id))).toBe(before);
    expect(await queries.getArrival(a.id, a.branchId, id)).toBeNull();
  });

  it("turns into a visit from Create Job Card", async () => {
    const id = await book();
    const r = await createServiceOrder({
      vehicleId: a.vehicleId, odometerIn: "45300", source: "walk_in", complaint: "Periodic service", advisorStaffId: "", engineerStaffId: "", expectedDate: "", allowSecondOpenJob: true,
      services: [], parts: [], charges: [], discountMode: "amount", discountValue: "", withGst: true, notes: "", appointmentId: id,
    });
    expect(r).toMatchObject({ ok: true });
    expect((await row(id)).status).toBe("checked_in");
  });

  it("refuses to check in a request nobody confirmed, or one at another branch", async () => {
    const input = { vehicleId: a.vehicleId, odometerIn: "45400", source: "walk_in" as const, complaint: "AC", allowSecondOpenJob: true };
    expect(await checkIn({ ...input, appointmentId: await request(a) })).toMatchObject({ ok: false, message: expect.stringContaining("Confirm") });
    const elsewhere = await request(a, { status: "confirmed", branchId: a.otherBranchId });
    expect(await checkIn({ ...input, appointmentId: elsewhere })).toMatchObject({ ok: false, message: expect.stringContaining("another branch") });
  });

  it("keeps garages, branches and rights apart", async () => {
    const theirs = await request(b);
    const reg = await register(b);
    expect(await actions.confirmAppointment(theirs, soon())).toMatchObject({ ok: false });
    expect(await actions.acceptRegistration(reg.linkId, null)).toMatchObject({ ok: false });
    expect(await queries.getAppointment(a.id, [a.branchId, b.branchId], theirs)).toBeNull();
    expect(await queries.getRegistration(a.id, reg.linkId)).toBeNull();
    expect((await queries.listRegistrations(a.id, "new", PARAMS)).rows.map((r) => r.id)).not.toContain(reg.linkId);
    // Someone limited to the second branch can't touch the first one's.
    const mine = await request(a);
    auth.ctx = { ...a.ctx, branches: [(a.ctx.branches as unknown[])[1]] };
    expect(await actions.confirmAppointment(mine, soon())).toMatchObject({ ok: false });
    auth.ctx = a.ctx;
    auth.rights = new Set(["appointments.view"]);
    expect(await actions.confirmAppointment(mine, soon())).toMatchObject({ ok: false });
    expect((await row(mine)).status).toBe("requested");
  });

  it("lists by tab and finds by registration, name or mobile", async () => {
    const id = await request(a, { contactName: "Farhan Ali", contactPhone: "+918888877777", registrationNo: "GJ 01 AB 4321" });
    for (const q of ["farhan", "88888 77777", "gj01ab"]) expect((await queries.listAppointments(a.id, a.branchId, "requests", { ...PARAMS, q })).rows.map((r) => r.id)).toEqual([id]);
    expect((await queries.listAppointments(a.id, a.branchId, "past", { ...PARAMS, q: "farhan" })).total).toBe(0);
    expect((await queries.appointmentStats(a.id, a.branchId)).requests).toBeGreaterThan(0);
  });

  it("accepts a registration as a new customer with their car, and gives them their bookings", async () => {
    const reg = await register(a);
    const apt = await request(a, { customerLinkId: reg.linkId });
    const r = await actions.acceptRegistration(reg.linkId, null);
    if (!r.ok) throw new Error(r.message);
    expect(await link(reg.linkId)).toMatchObject({ status: "linked", customerId: r.data.customerId });
    expect((await row(apt)).customerId).toBe(r.data.customerId);
    const cars = await db.select().from(schema.vehicle).where(eq(schema.vehicle.customerId, r.data.customerId));
    expect(cars).toHaveLength(1);
    expect(await actions.acceptRegistration(reg.linkId, null)).toMatchObject({ ok: false, message: expect.stringContaining("already answered") });
  });

  it("only hints at a customer with the same mobile, and links one app account to a record", async () => {
    const first = await register(a, { phone: "+919820125533", plate: "MH-12-CD-5678" });
    expect((await queries.getRegistration(a.id, first.linkId))!.matches.map((m) => m.id)).toEqual([a.customerId]);
    expect((await link(first.linkId)).customerId).toBeNull();
    expect(await actions.acceptRegistration(first.linkId, a.customerId)).toMatchObject({ ok: true });
    const second = await register(a);
    expect(await actions.acceptRegistration(second.linkId, a.customerId)).toMatchObject({ ok: false, message: expect.stringContaining("already linked") });
    expect(await actions.acceptRegistration(second.linkId, b.customerId)).toMatchObject({ ok: false });
  });

  it("puts a matching email first, never shows it, and links neither by itself", async () => {
    const [byMail] = await db.insert(schema.customer).values({ garageId: a.id, code: `CU-M${stamp}`, name: "Asha V.", phone: "+919811111111", email: `Asha.${stamp}@Example.test` }).returning();
    const [byPhone] = await db.insert(schema.customer).values({ garageId: a.id, code: `CU-P${stamp}`, name: "Their Brother", phone: "+919822222222" }).returning();
    const reg = await register(a, { email: `asha.${stamp}@example.test`, phone: "+919822222222" });
    const shown = (await queries.getRegistration(a.id, reg.linkId))!;
    expect(shown.matches.map((m) => [m.id, m.sameEmail])).toEqual([[byMail!.id, true], [byPhone!.id, false]]);
    expect(JSON.stringify(shown).toLowerCase()).not.toContain("example.test");
    expect((await link(reg.linkId)).status).toBe("requested");
  });

  it("lets two customers give the same mobile number, and keeps emails and Google accounts unique", async () => {
    const one = await register(a, { phone: "+919833333333" });
    const two = await register(b, { phone: "+919833333333" });
    const google = (id: string, userId: string) => db.insert(schema.customerAuthAccount).values({ id, userId, providerId: "google", accountId: `sub-${stamp}` });
    await google(`g1-${stamp}`, one.accountId);
    await expect(google(`g2-${stamp}`, two.accountId)).rejects.toThrow();
    await expect(register(a, { email: "Mixed.Case@example.test" })).rejects.toThrow();
    n--; // the refused account was never made
  });

  it("never moves a car that belongs to someone else", async () => {
    const reg = await register(a, { plate: "MH-12-CD-5678" });
    expect(await actions.acceptRegistration(reg.linkId, null)).toMatchObject({ ok: true, message: expect.stringContaining("under another customer") });
    const [v] = await db.select().from(schema.vehicle).where(eq(schema.vehicle.id, a.vehicleId));
    expect(v!.customerId).toBe(a.customerId);
  });

  it("needs the Customers right to add a customer, and declines with a reason", async () => {
    const reg = await register(a);
    auth.rights = new Set(["appointments.edit"]);
    expect(await actions.acceptRegistration(reg.linkId, null)).toMatchObject({ ok: false });
    expect(await actions.declineRegistration(reg.linkId, { reason: "Wrong garage" })).toMatchObject({ ok: true });
    expect(await queries.getRegistration(a.id, reg.linkId)).toBeNull(); // their details are gone from the garage's screens
  });

  it("survives a backup restore: bookings return, and app links keep pointing at the same customer", async () => {
    const reg = await register(b);
    auth.ctx = b.ctx;
    const r = await actions.acceptRegistration(reg.linkId, null);
    if (!r.ok) throw new Error(r.message);
    const kept = await request(b, { customerLinkId: reg.linkId, customerId: r.data.customerId });
    const gone = await register(b);
    const orphan = await request(b, { customerLinkId: gone.linkId });
    const made = await createBackup({ garageId: b.id, kind: "manual", userId });
    await db.delete(schema.customerAccount).where(eq(schema.customerAccount.id, gone.accountId)); // deleted their account since
    await restoreBackup({ garageId: b.id, opened: openBackupFor(b.id, made.file), backupId: made.id, safetyBackupId: made.id, actor: b.ctx as never });
    expect(await link(reg.linkId)).toMatchObject({ status: "linked", customerId: r.data.customerId });
    expect(await row(kept)).toMatchObject({ customerLinkId: reg.linkId, customerId: r.data.customerId });
    expect(await row(orphan)).toMatchObject({ customerLinkId: null, contactName: "App Customer" });
    expect((await queries.getRegistration(b.id, reg.linkId))!.customer?.id).toBe(r.data.customerId);
  });
});
