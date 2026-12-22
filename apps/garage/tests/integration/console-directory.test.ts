import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { registrationKey } from "@bms-carvolf/core/lib/numbering";

/*
 * The customer directory (docs/security/rbac-permission-matrix.md → Customer directory) against a
 * real database: the real DAL and grant checks, with only the edges faked (Better Auth's session
 * lookup, Next's request cookies and cacheLife), as in platform-garages.test.ts.
 */
vi.hoisted(() => {
  process.env.CONSOLE_DIRECTORY_ENABLED = "true";
});
const session = vi.hoisted(() => ({ user: null as null | { id: string; name: string; email: string } }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string | { name: string }) => void jar.delete(typeof k === "string" ? k : k.name),
  }),
}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined }));
const signedIn = vi.hoisted(() => new Set<string>());
vi.mock("@bms-carvolf/core/server/auth/auth", async () => {
  const { db } = await import("@bms-carvolf/core/server/db");
  const s = await import("@bms-carvolf/database/schema");
  const { sessionPolicy } = await import("@bms-carvolf/authorization/session-policy");
  const { appSurface } = await import("@bms-carvolf/authorization/surface");
  return {
    auth: {
      api: {
        getSession: async () => {
          if (!session.user) return null;
          const id = `dir-${session.user.id}`;
          if (!signedIn.has(id)) {
            signedIn.add(id);
            await db.insert(s.session).values({ id, token: id, userId: session.user.id, app: sessionPolicy(appSurface()).app, expiresAt: new Date(Date.now() + 3_600_000) });
          }
          return { user: session.user, session: { id } };
        },
      },
    },
  };
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("console directory (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const superId = `dir-super-${stamp}`;
  const otherSuperId = `dir-super2-${stamp}`;
  const adminId = `dir-admin-${stamp}`;
  const users = [superId, otherSuperId, adminId];
  const as = (id: string) => (session.user = { id, name: id, email: `${id}@example.test` });
  let garageId = "";
  let customerId = "";
  let actions: typeof import("@bms-carvolf/core/features/platform/directory/actions");
  let queries: typeof import("@bms-carvolf/core/features/platform/directory/queries");
  let DIRECTORY_COOKIE = "";
  const params = { page: 1, size: 25 };

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/platform/directory/actions");
    queries = await import("@bms-carvolf/core/features/platform/directory/queries");
    ({ DIRECTORY_COOKIE } = await import("@bms-carvolf/core/features/platform/directory/access"));
    await db.insert(schema.user).values(users.map((id) => ({ id, name: id, email: `${id}@example.test`, twoFactorEnabled: true })));
    await db.insert(schema.platformAdmin).values([
      { userId: superId, role: "super_admin", status: "active" },
      { userId: otherSuperId, role: "super_admin", status: "active" },
      { userId: adminId, role: "admin", status: "active", areas: ["garages"] },
    ]);
    const [g] = await db.insert(schema.garage).values({ code: `DIR${stamp.slice(-5)}`, name: `Directory Motors ${stamp}`, status: "active", requiresApproval: false }).returning({ id: schema.garage.id });
    garageId = g!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: `Ravi Sharma ${stamp}`, phone: "+919829010007", email: "ravi@example.test" }).returning({ id: schema.customer.id });
    customerId = c!.id;
    await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti Suzuki", model: "Swift", registrationNo: `RJ 14 DR ${stamp.slice(-4)}`, registrationKey: registrationKey(`RJ14DR${stamp.slice(-4)}`), qrToken: `dir-${stamp}` });
  });

  afterAll(async () => {
    if (garageId) await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await db.delete(schema.directoryGrant).where(inArray(schema.directoryGrant.adminUserId, users));
    await db.delete(schema.activityLog).where(inArray(schema.activityLog.actorId, users));
    await db.delete(schema.securityEvent).where(inArray(schema.securityEvent.userId, users));
    await db.delete(schema.user).where(inArray(schema.user.id, users));
    await pool.end();
  });

  it("shows nothing without a grant, and needs a real reason", async () => {
    as(superId);
    jar.clear();
    await expect(queries.listDirectoryCustomers(params, {})).rejects.toThrow(/reason/);
    expect(await actions.openDirectory({ reason: "abc" })).toMatchObject({ ok: false, fieldErrors: { reason: expect.any(Array) } });
  });

  it("a Super Admin with a reason sees every garage's customers, masked, and each view is logged", async () => {
    as(superId);
    jar.clear();
    expect(await actions.openDirectory({ reason: "Ticket 4821: missing customer" })).toMatchObject({ ok: true });
    expect(jar.get(DIRECTORY_COOKIE)).toMatch(/^[0-9a-f-]{36}$/);

    const list = await queries.listDirectoryCustomers({ ...params, q: `Ravi Sharma ${stamp}` }, { garageId });
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ id: customerId, phone: "98•••••007", vehicles: 1, garage: { id: garageId } });
    expect(JSON.stringify(list.rows)).not.toContain("9829010007");

    const vehicles = await queries.listDirectoryVehicles(params, { garageId });
    expect(vehicles.rows[0]).toMatchObject({ owner: { id: customerId }, garage: { id: garageId } });
    expect(Object.keys(vehicles.rows[0]!)).not.toContain("phone");

    const views = await db.select({ detail: schema.securityEvent.detail }).from(schema.securityEvent).where(and(eq(schema.securityEvent.userId, superId), eq(schema.securityEvent.event, "directory_viewed")));
    expect(views.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(views)).not.toContain("Ravi");
    expect(views.map((v) => (v.detail as { searched?: boolean }).searched)).toContain(true);
  });

  it("names each customer's newest linked vehicles, never a deleted one or another customer's", async () => {
    as(superId);
    const [other] = await db.insert(schema.customer).values({ garageId, code: "CU-0002", name: `Meena Joshi ${stamp}`, phone: "+919829010008" }).returning({ id: schema.customer.id });
    const add = (n: number, owner: string, deletedAt: Date | null = null) => {
      const reg = `RJ14LV${stamp.slice(-3)}${n}`;
      return { garageId, customerId: owner, make: "Hyundai", model: `i${n}0`, registrationNo: reg, registrationKey: registrationKey(reg), qrToken: `dir-${stamp}-${n}`, createdAt: new Date(Date.now() + n * 60_000), deletedAt };
    };
    const extra = await db.insert(schema.vehicle).values([add(1, customerId), add(2, customerId), add(3, customerId), add(4, customerId, new Date())]).returning({ id: schema.vehicle.id });
    try {
      const { rows } = await queries.listDirectoryCustomers(params, { garageId });
      const ravi = rows.find((r) => r.id === customerId)!;
      expect(ravi.vehicles).toBe(4);
      expect(ravi.linkedVehicles.map((v) => v.vehicle)).toEqual(["Hyundai i30", "Hyundai i20", "Hyundai i10"]);
      expect(rows.find((r) => r.id === other!.id)).toMatchObject({ vehicles: 0, linkedVehicles: [] });
    } finally {
      await db.delete(schema.vehicle).where(inArray(schema.vehicle.id, extra.map((v) => v.id)));
      await db.delete(schema.customer).where(eq(schema.customer.id, other!.id));
    }
  });

  it("a profile shows full details and lands in the garage's own activity log", async () => {
    as(superId);
    const profile = await queries.getDirectoryCustomer(customerId);
    expect(profile?.customer).toMatchObject({ phone: "+919829010007", email: "ravi@example.test" });
    expect(profile?.vehicles).toHaveLength(1);
    const trail = await db.select({ action: schema.activityLog.action, summary: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityId, customerId)));
    expect(trail).toEqual([expect.objectContaining({ action: "view", summary: expect.stringContaining("CU-0001") })]);
    expect(await queries.getDirectoryCustomer(randomUUID())).toBeNull();
  });

  it("expired, ended or someone else's grants open nothing", async () => {
    as(superId);
    const grantId = jar.get(DIRECTORY_COOKIE)!;
    await db.update(schema.directoryGrant).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.directoryGrant.id, grantId));
    await expect(queries.listDirectoryCustomers(params, {})).rejects.toThrow();
    await db.update(schema.directoryGrant).set({ expiresAt: new Date(Date.now() + 3_600_000), endedAt: new Date(), endReason: "exited" }).where(eq(schema.directoryGrant.id, grantId));
    await expect(queries.listDirectoryCustomers(params, {})).rejects.toThrow();

    // Another Super Admin's grant id in this person's cookie.
    const [other] = await db.insert(schema.directoryGrant).values({ adminUserId: otherSuperId, reason: "Their own ticket", expiresAt: new Date(Date.now() + 3_600_000) }).returning({ id: schema.directoryGrant.id });
    jar.set(DIRECTORY_COOKIE, other!.id);
    await expect(queries.listDirectoryCustomers(params, {})).rejects.toThrow();
  });

  it("opening again replaces the old grant, and Close ends it", async () => {
    as(superId);
    jar.clear();
    await actions.openDirectory({ reason: "First look at the directory" });
    const first = jar.get(DIRECTORY_COOKIE)!;
    await actions.openDirectory({ reason: "Second look at the directory" });
    const [old] = await db.select({ endReason: schema.directoryGrant.endReason }).from(schema.directoryGrant).where(eq(schema.directoryGrant.id, first));
    expect(old?.endReason).toBe("replaced");
    expect(await actions.exitDirectory()).toMatchObject({ ok: true });
    expect(jar.has(DIRECTORY_COOKIE)).toBe(false);
    const open = await db.select({ id: schema.directoryGrant.id }).from(schema.directoryGrant).where(and(eq(schema.directoryGrant.adminUserId, superId)));
    const ended = await db.select({ endedAt: schema.directoryGrant.endedAt }).from(schema.directoryGrant).where(inArray(schema.directoryGrant.id, open.map((o) => o.id)));
    expect(ended.every((e) => e.endedAt !== null)).toBe(true);
  });

  it("an Admin (not Super Admin) can't open or read it, even with a Super Admin's grant cookie", async () => {
    as(superId);
    jar.clear();
    await actions.openDirectory({ reason: "Super Admin's own access" });
    const superGrant = jar.get(DIRECTORY_COOKIE)!;
    as(adminId);
    expect(await actions.openDirectory({ reason: "Admin wants to look" })).toMatchObject({ ok: false });
    jar.set(DIRECTORY_COOKIE, superGrant);
    await expect(queries.listDirectoryCustomers(params, {})).rejects.toThrow();
    await expect(queries.getDirectoryCustomer(customerId)).rejects.toThrow();
  });
});
