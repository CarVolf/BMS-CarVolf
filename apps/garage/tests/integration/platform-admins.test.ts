import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

const url = process.env.TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  const guard = async (area?: string, opts: { superAdmin?: boolean } = {}) => {
    const ctx = h.ctx as { platform: { role: string; areas: string[] } } | null;
    if (!ctx?.platform) throw new ForbiddenError();
    if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
    if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
    return ctx;
  };
  return { ForbiddenError, assertPlatform: guard, requirePlatform: guard };
});
vi.mock("next/cache", () => ({ updateTag: () => {}, revalidateTag: () => {}, cacheTag: () => {}, cacheLife: () => {} }));

const ALL_AREAS = ["garages", "approvals", "plans", "features", "vehicle_master", "service_master", "locations", "parts_master", "admins", "branding"];
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

describe.skipIf(!url)("platform admins (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36);
  const domain = `pa-${stamp}.example.test`;
  const superId = `pa-super-${stamp}`;
  let superRowId = "";

  let actions: typeof import("@bms-carvolf/core/features/platform/admins/actions");
  let activation: typeof import("@bms-carvolf/core/features/platform/admins/activation");
  let authModule: typeof import("@bms-carvolf/core/server/auth/auth");

  const asSuper = () => {
    h.ctx = { user: { id: superId, name: "Test Super Admin", email: `super@${domain}` }, platform: { role: "super_admin", areas: ALL_AREAS }, garage: null, staff: null };
  };
  const rowFor = async (email: string) => {
    const [u] = await db.select().from(schema.user).where(eq(schema.user.email, email));
    if (!u) return null;
    const [a] = await db.select().from(schema.platformAdmin).where(eq(schema.platformAdmin.userId, u.id));
    return a ? { ...a, user: u } : null;
  };
  const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: superId, name: "Test Super Admin", email: `super@${domain}` });
    const [row] = await db.insert(schema.platformAdmin).values({ userId: superId, role: "super_admin", status: "active" }).returning();
    superRowId = row!.id;
    actions = await import("@bms-carvolf/core/features/platform/admins/actions");
    activation = await import("@bms-carvolf/core/features/platform/admins/activation");
    authModule = await import("@bms-carvolf/core/server/auth/auth");
  });

  afterAll(async () => {
    const users = await db.select({ id: schema.user.id }).from(schema.user).where(like(schema.user.email, `%@${domain}`));
    const ids = users.map((u) => u.id);
    if (ids.length) {
      await db.delete(schema.activityLog).where(inArray(schema.activityLog.actorId, ids));
      await db.delete(schema.verification).where(inArray(schema.verification.identifier, ids.map((id) => `staff-invite:${id}`)));
      await db.delete(schema.user).where(inArray(schema.user.id, ids)); // cascades platform_admin and accounts
    }
    await pool.end();
  });

  it("refuses admins who aren't Super Admins, and callers without the area", async () => {
    h.ctx = { user: { id: superId, name: "x", email: "x" }, platform: { role: "admin", areas: ALL_AREAS }, garage: null, staff: null };
    const r = await actions.inviteAdmin({ name: "Priya Sharma", email: `priya@${domain}`, role: "admin", areas: ["garages"] });
    expect(r).toEqual({ ok: false, message: "Only a Super Admin can do that." });
    expect((await actions.updateAdmin(superRowId, { role: "admin", areas: ["garages"] })).ok).toBe(false);
    expect((await actions.setAdminStatus(superRowId, "disabled")).ok).toBe(false);
    expect(await rowFor(`priya@${domain}`)).toBeNull();
  });

  it("invites by email: creates the user, an invited platform_admin row and only a hash of the one-time token", async () => {
    asSuper();
    const r = await actions.inviteAdmin({ name: "Priya Sharma", email: `  Priya@${domain.toUpperCase()} `, role: "admin", areas: ["vehicle_master", "garages", "garages"] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.url).toContain("/set-password?token=");
    const token = tokenOf(r.data.url!);

    const row = await rowFor(`priya@${domain}`);
    expect(row).toMatchObject({ role: "admin", status: "invited", areas: ["garages", "vehicle_master"], invitedBy: superId });
    const tokens = await db.select().from(schema.verification).where(eq(schema.verification.identifier, `staff-invite:${row!.userId}`));
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.value).toBe(sha(token));
    expect(tokens[0]!.value).not.toContain(token);
    expect(tokens[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000);

    const [log] = await db.select().from(schema.activityLog).where(eq(schema.activityLog.entityId, row!.id));
    expect(log).toMatchObject({ action: "create", entityType: "platform_admin", garageId: null, actorId: superId });

    const again = await actions.inviteAdmin({ name: "Priya", email: `priya@${domain}`, role: "admin", areas: ["garages"] });
    expect(again.ok).toBe(false);
  });

  it("resend replaces the link; setting the password activates the invite", async () => {
    asSuper();
    const row = await rowFor(`priya@${domain}`);
    const before = await db.select().from(schema.verification).where(eq(schema.verification.identifier, `staff-invite:${row!.userId}`));
    const r = await actions.resendAdminInvite(row!.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const after = await db.select().from(schema.verification).where(eq(schema.verification.identifier, `staff-invite:${row!.userId}`));
    expect(after).toHaveLength(1);
    expect(after[0]!.value).not.toBe(before[0]!.value);
    expect(after[0]!.value).toBe(sha(tokenOf(r.data.url!)));

    expect(await activation.activatePlatformInvite(db as never, row!.userId)).toBe(true);
    expect((await rowFor(`priya@${domain}`))!.status).toBe("active");
    expect(await activation.activatePlatformInvite(db as never, row!.userId)).toBe(false);
  });

  it("gives someone who already has a password active access without a reset link", async () => {
    asSuper();
    const c = await authModule.auth.$context;
    const u = await c.internalAdapter.createUser({ email: `ravi@${domain}`, name: "Ravi Verma", emailVerified: true }, { method: "admin" });
    await c.internalAdapter.linkAccount({ userId: u.id, providerId: "credential", accountId: u.id, password: await c.password.hash(`pw-${stamp}-long`) });
    const r = await actions.inviteAdmin({ name: "Ravi Verma", email: `ravi@${domain}`, role: "super_admin", areas: ["garages"] });
    expect(r).toMatchObject({ ok: true, data: { url: null } });
    expect(await rowFor(`ravi@${domain}`)).toMatchObject({ status: "active", role: "super_admin", areas: [] });
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, `staff-invite:${u.id}`))).toHaveLength(0);
  });

  it("stops a Super Admin demoting or disabling themself", async () => {
    asSuper();
    const demote = await actions.updateAdmin(superRowId, { role: "admin", areas: ["garages"] });
    expect(demote).toEqual({ ok: false, message: "You can't change your own role. Ask another Super Admin." });
    const disable = await actions.setAdminStatus(superRowId, "disabled");
    expect(disable).toEqual({ ok: false, message: "You can't disable your own access." });
    expect((await db.select().from(schema.platformAdmin).where(eq(schema.platformAdmin.id, superRowId)))[0]).toMatchObject({ role: "super_admin", status: "active" });
  });

  it("edits another admin's role and areas, and disables and re-enables them", async () => {
    asSuper();
    const ravi = await rowFor(`ravi@${domain}`);
    // Another active Super Admin remains (the test actor), so Ravi can be demoted.
    const r = await actions.updateAdmin(ravi!.id, { role: "admin", areas: ["branding"] });
    expect(r.ok).toBe(true);
    expect(await rowFor(`ravi@${domain}`)).toMatchObject({ role: "admin", areas: ["branding"] });
    expect((await actions.updateAdmin(ravi!.id, { role: "admin", areas: [] })).ok).toBe(false);

    expect((await actions.setAdminStatus(ravi!.id, "disabled")).ok).toBe(true);
    expect((await rowFor(`ravi@${domain}`))!.status).toBe("disabled");
    expect((await actions.setAdminStatus(ravi!.id, "active")).ok).toBe(true);
    expect((await rowFor(`ravi@${domain}`))!.status).toBe("active"); // has a password
  });

  it("disabling an invited admin kills the pending link; enabling returns them to Invited", async () => {
    asSuper();
    const r = await actions.inviteAdmin({ name: "Anil Kumar", email: `anil@${domain}`, role: "admin", areas: ["locations"] });
    expect(r.ok).toBe(true);
    const anil = await rowFor(`anil@${domain}`);
    expect((await actions.setAdminStatus(anil!.id, "disabled")).ok).toBe(true);
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, `staff-invite:${anil!.userId}`))).toHaveLength(0);
    expect((await actions.resendAdminInvite(anil!.id)).ok).toBe(false);
    expect((await actions.setAdminStatus(anil!.id, "active")).ok).toBe(true);
    expect((await rowFor(`anil@${domain}`))!.status).toBe("invited");
  });

  it("lists admins with password state, inviter and stats", async () => {
    asSuper();
    const q = await import("@bms-carvolf/core/features/platform/admins/queries");
    const { rows, total } = await q.listAdmins({ page: 1, size: 25, q: domain, sort: { field: "added", dir: "asc" } });
    expect(total).toBe(4);
    const byEmail = Object.fromEntries(rows.map((r) => [r.email, r]));
    expect(byEmail[`ravi@${domain}`]).toMatchObject({ hasPassword: true, invitedByName: "Test Super Admin", status: "active" });
    expect(byEmail[`anil@${domain}`]).toMatchObject({ hasPassword: false, status: "invited", areas: ["locations"] });
    expect((await q.listAdmins({ page: 1, size: 25, q: domain }, { status: "invited" })).total).toBe(1);
    const stats = await q.adminStats();
    expect(stats.total).toBeGreaterThanOrEqual(4);
    expect(stats.invited).toBeGreaterThanOrEqual(1);
  });

  it("records an admin's mobile and recovery email on invite and edit", async () => {
    asSuper();
    const sameEmail = await actions.inviteAdmin({ name: "Neha Jain", email: `neha@${domain}`, recoveryEmail: `neha@${domain}`, role: "admin", areas: ["garages"] });
    expect(sameEmail.ok).toBe(false);
    const r = await actions.inviteAdmin({ name: "Neha Jain", email: `neha@${domain}`, phone: "94140 55678", recoveryEmail: "Neha.Personal@Gmail.com", role: "admin", areas: ["garages"] });
    expect(r.ok).toBe(true);
    const contact = async () => (await db.select({ phone: schema.user.phone, recoveryEmail: schema.user.recoveryEmail }).from(schema.user).where(eq(schema.user.email, `neha@${domain}`)))[0];
    expect(await contact()).toEqual({ phone: "+919414055678", recoveryEmail: "neha.personal@gmail.com" });
    const neha = await rowFor(`neha@${domain}`);
    // Contact change only: access is untouched.
    expect((await actions.updateAdmin(neha!.id, { phone: "98290 12345", recoveryEmail: "neha.alt@gmail.com", role: "admin", areas: ["garages"] })).ok).toBe(true);
    expect(await contact()).toEqual({ phone: "+919829012345", recoveryEmail: "neha.alt@gmail.com" });
    expect(await rowFor(`neha@${domain}`)).toMatchObject({ role: "admin", areas: ["garages"] });
    const same = await actions.updateAdmin(neha!.id, { recoveryEmail: `neha@${domain}`, role: "admin", areas: ["garages"] });
    expect(same).toMatchObject({ ok: false, fieldErrors: { recoveryEmail: [expect.stringMatching(/different email/)] } });
  });

  it("changes only access from the Console app, keeping name and contact details", async () => {
    asSuper();
    const r = await actions.inviteAdmin({ name: "Kabir Shah", email: `kabir@${domain}`, phone: "98111 22334", recoveryEmail: "kabir.home@gmail.com", role: "admin", areas: ["garages"] });
    expect(r.ok).toBe(true);
    const kabir = await rowFor(`kabir@${domain}`);
    const changed = await actions.updateAdminAccess(kabir!.id, { role: "admin", areas: ["plans", "garages"] });
    expect(changed.ok).toBe(true);
    const after = await rowFor(`kabir@${domain}`);
    expect(after).toMatchObject({ role: "admin", areas: ["garages", "plans"], platformRoleId: null });
    expect(after!.user).toMatchObject({ name: "Kabir Shah", phone: "+919811122334", recoveryEmail: "kabir.home@gmail.com" });
    // The same rules as updateAdmin: no Admin without areas, and nobody changes their own role.
    expect((await actions.updateAdminAccess(kabir!.id, { role: "admin", areas: [] })).ok).toBe(false);
    expect(await actions.updateAdminAccess(superRowId, { role: "admin", areas: ["garages"] })).toMatchObject({ ok: false, message: expect.stringMatching(/own role/) });
  });
});
