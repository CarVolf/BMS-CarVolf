import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { gstinChecksumValid } from "@bms-carvolf/core/lib/validation";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const guard = async (area: string, opts: { superAdmin?: boolean } = {}) => {
    const ctx = h.ctx as { platform: { role: string; areas: string[] } };
    if (!ctx.platform.areas.includes(area) || (opts.superAdmin && ctx.platform.role !== "super_admin")) throw new ForbiddenError("You don't have permission to do that.");
    return ctx;
  };
  return { ForbiddenError, assertPlatform: guard, requirePlatform: guard };
});
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

/** A GSTIN with a right check digit, for a state code. */
export function gstinFor(code: string, serial = "1234") {
  for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (gstinChecksumValid(`${code}AABCS${serial}B1Z${c}`)) return `${code}AABCS${serial}B1Z${c}`;
  throw new Error("no check digit");
}

/* CarVolf's shared list of insurers: one GST registration per state, and nothing deleted that a garage used. */
describe.skipIf(!url)("insurers list (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36);
  const userId = `ins-${stamp}`;
  const as = (role: "admin" | "super_admin", areas = ["insurers"]) => (h.ctx = { user: { id: userId, name: "Neha", email: "neha@example.test" }, platform: { role, areas } });
  let actions: typeof import("@bms-carvolf/core/features/platform/masters/insurer-actions");
  let queries: typeof import("@bms-carvolf/core/features/platform/masters/insurer-queries");
  const input = (name: string, offices: { gstin: string; address: string }[] = [], over = {}) => ({ name: `${name} ${stamp}`, kind: "insurer" as const, isActive: true, offices, ...over });
  const add = async (...a: Parameters<typeof input>) => {
    const r = await actions.saveInsurer(null, input(...a));
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.data.id;
  };
  const find = async (id: string) => (await queries.listInsurers()).find((r) => r.id === id);

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/platform/masters/insurer-actions");
    queries = await import("@bms-carvolf/core/features/platform/masters/insurer-queries");
    await db.insert(schema.user).values({ id: userId, name: "Neha", email: `${userId}@example.test` });
    await db.insert(schema.state).values([{ name: "Rajasthan", code: "RJ", gstCode: "08" }, { name: "Maharashtra", code: "MH", gstCode: "27" }]).onConflictDoNothing();
  });
  afterAll(async () => {
    await db.delete(schema.garage).where(eq(schema.garage.code, `INS${stamp}`.toUpperCase()));
    await db.delete(schema.insurer).where(like(schema.insurer.name, `%${stamp}`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, userId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("adds one, reads its state from the GSTIN, and changes its registrations", async () => {
    as("admin");
    const id = await add("Safe General", [{ gstin: gstinFor("08").toLowerCase(), address: "MI Road, Jaipur" }]);
    expect(await find(id)).toMatchObject({ kind: "insurer", isActive: true, used: 0, offices: [{ stateName: "Rajasthan", gstin: gstinFor("08"), address: "MI Road, Jaipur" }] });
    const [office] = await db.select().from(schema.insurerOffice).where(eq(schema.insurerOffice.insurerId, id));
    expect(await actions.saveInsurer(id, input("Safe General", [{ gstin: gstinFor("08", "9999"), address: "" }, { gstin: gstinFor("27"), address: "Mumbai" }]))).toMatchObject({ ok: true, message: "Insurer updated." });
    expect((await find(id))!.offices.map((o) => [o.stateName, o.gstin])).toEqual([["Maharashtra", gstinFor("27")], ["Rajasthan", gstinFor("08", "9999")]]);
    // The same row, so invoices that point at it still do.
    expect((await db.select().from(schema.insurerOffice).where(eq(schema.insurerOffice.id, office!.id)))[0]).toMatchObject({ gstin: gstinFor("08", "9999") });
    expect(await actions.saveInsurer(id, input("Safe General", [{ gstin: gstinFor("27"), address: "Mumbai" }, { gstin: gstinFor("08", "9999"), address: "" }]))).toMatchObject({ message: "No changes to save." });
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "insurer"), eq(schema.activityLog.entityId, id)));
    expect(logs.map((l) => l.action).sort()).toEqual(["create", "update"]);
  });

  it("points at what is wrong", async () => {
    as("admin");
    await add("Twice");
    const right = gstinFor("08");
    const wrong = right.slice(0, -1) + (right.endsWith("A") ? "B" : "A"); // the check digit no longer fits
    expect(await actions.saveInsurer(null, { ...input("x"), name: `TWICE ${stamp}` })).toMatchObject({ ok: false, fieldErrors: { name: [expect.stringMatching(/already on the list/)] } });
    expect(await actions.saveInsurer(null, input("Bad", [{ gstin: wrong, address: "" }]))).toMatchObject({ ok: false, fieldErrors: { "offices.0.gstin": [expect.any(String)] } });
    expect(await actions.saveInsurer(null, input("Two", [{ gstin: gstinFor("08"), address: "" }, { gstin: gstinFor("08", "7777"), address: "" }]))).toMatchObject({ ok: false, fieldErrors: { "offices.1.gstin": [expect.stringMatching(/already a registration/)] } });
    expect(await actions.saveInsurer(null, input("Nowhere", [{ gstin: gstinFor("99"), address: "" }]))).toMatchObject({ ok: false, fieldErrors: { "offices.0.gstin": [expect.stringMatching(/No state/)] } });
  });

  it("keeps what garages have used, whoever asks", async () => {
    as("super_admin");
    const id = await add("Used", [{ gstin: gstinFor("08"), address: "" }, { gstin: gstinFor("27"), address: "" }]);
    const [g] = await db.insert(schema.garage).values({ code: `INS${stamp}`.toUpperCase(), name: "Body Works" }).returning();
    const [b] = await db.insert(schema.branch).values({ garageId: g!.id, code: "M", name: "Main" }).returning();
    const [c] = await db.insert(schema.customer).values({ garageId: g!.id, code: "CU-1", name: "Ravi", phone: "+919829012345" }).returning();
    const [office] = await db.select({ id: schema.insurerOffice.id }).from(schema.insurerOffice).innerJoin(schema.state, eq(schema.state.id, schema.insurerOffice.stateId)).where(and(eq(schema.insurerOffice.insurerId, id), eq(schema.state.gstCode, "08")));
    await db.insert(schema.invoice).values({ garageId: g!.id, branchId: b!.id, customerId: c!.id, payer: "insurer", insurerId: id, insurerOfficeId: office!.id, customerName: "Used" });
    expect((await find(id))!.used).toBe(1);
    expect(await actions.deleteInsurer(id)).toMatchObject({ ok: false, message: expect.stringMatching(/1 claim, invoice or payment names it.*Inactive/) });
    expect(await actions.saveInsurer(id, input("Used", [{ gstin: gstinFor("27"), address: "" }]))).toMatchObject({ ok: false, fieldErrors: { offices: [expect.stringMatching(/Rajasthan registration is on invoices/)] } });
    expect(await actions.saveInsurer(id, input("Used", [{ gstin: gstinFor("08"), address: "" }]))).toMatchObject({ ok: true }); // the unused one goes
    await db.delete(schema.invoice).where(inArray(schema.invoice.insurerId, [id]));
    expect(await actions.deleteInsurer(id)).toMatchObject({ ok: true });
  });

  it("is for people with the Insurers area, and deleting for Super Admins", async () => {
    as("super_admin");
    const id = await add("Guarded");
    as("admin", ["parts_master"]);
    await expect(queries.listInsurers()).rejects.toThrow(/permission/);
    expect(await actions.saveInsurer(id, input("Guarded"))).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    as("admin");
    expect(await actions.deleteInsurer(id)).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    expect(await find(id)).toBeDefined();
  });
});
