import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { hashInviteToken, inviteIdentifier, newInviteToken } from "@bms-carvolf/core/features/staff/invite-token";
import { resetEmailKey, resetIdentifier } from "@bms-carvolf/core/features/account/password-reset";

/*
 * Self-service password reset (Forgot Password): the request answers the same for every address and
 * mints a link only for someone who can sign in; the link works once, ends every session and trusted
 * device, and leaves a pending invite alone. Runs the real actions against the database; only Next's
 * request plumbing is faked, and `after` work is run by hand.
 */
const later: (() => unknown)[] = [];
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => undefined,
  after: (fn: () => unknown) => void later.push(fn),
}));
async function runAfter() {
  while (later.length) await later.shift()!();
}

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("password reset (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const uid = `pr-${stamp}`;
  const gone = `pr-gone-${stamp}`;
  const email = `${uid}@example.test`;
  const goneEmail = `${gone}@example.test`;
  const unknownEmail = `pr-nobody-${stamp}@example.test`;
  let garageId = "";
  let staffId = "";
  let actions: typeof import("@bms-carvolf/core/features/account/password-reset-action");

  async function resetLink(who: string, expiresInMs = 600_000) {
    const token = newInviteToken();
    await db.delete(schema.verification).where(eq(schema.verification.identifier, resetIdentifier(who)));
    await db.insert(schema.verification).values({ id: `v-${who}-${Math.random()}`, identifier: resetIdentifier(who), value: hashInviteToken(token), expiresAt: new Date(Date.now() + expiresInMs) });
    return token;
  }
  const reset = (who: string, token: string, password = "Reset-pass-2026") => actions.resetPasswordFromLink({ uid: who, token, password, confirm: password });
  const resetRows = (who: string) => db.select().from(schema.verification).where(eq(schema.verification.identifier, resetIdentifier(who)));
  const clearLimits = () => db.delete(schema.rateLimit).where(like(schema.rateLimit.key, "app:%password%"));

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/account/password-reset-action");
    await db.insert(schema.user).values([
      { id: uid, name: "Sunita Rao", email },
      { id: gone, name: "Former Staff", email: goneEmail },
    ]);
    const [g] = await db.insert(schema.garage).values({ code: `PR${stamp}`, name: "Password Reset Garage", status: "active" }).returning();
    garageId = g!.id;
    const [r] = await db.insert(schema.role).values({ garageId, key: "technician", name: "Technician", permissions: {} }).returning();
    const [s] = await db
      .insert(schema.staff)
      .values([
        { garageId, userId: uid, roleId: r!.id, name: "Sunita Rao", phone: "+919811100041", employeeCode: "EMP-0001", status: "active" },
        { garageId, userId: gone, roleId: r!.id, name: "Former Staff", phone: "+919811100042", employeeCode: "EMP-0002", status: "disabled" },
      ])
      .returning();
    staffId = s!.id;
    await clearLimits();
  });

  afterAll(async () => {
    await db.delete(schema.securityEvent).where(inArray(schema.securityEvent.userId, [uid, gone]));
    await db.delete(schema.verification).where(inArray(schema.verification.identifier, [resetIdentifier(uid), resetIdentifier(gone), inviteIdentifier(uid), `trust-device-pr-${stamp}`]));
    await clearLimits();
    await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
    await db.delete(schema.staff).where(eq(schema.staff.garageId, garageId));
    await db.delete(schema.role).where(eq(schema.role.garageId, garageId));
    await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await db.delete(schema.account).where(inArray(schema.account.userId, [uid, gone]));
    await db.delete(schema.user).where(inArray(schema.user.id, [uid, gone]));
    await pool.end();
  });

  it("answers the same for a known, an unknown and a no-access address, and mints a link only for the known one", async () => {
    const answers = [await actions.requestPasswordReset({ email }), await actions.requestPasswordReset({ email: unknownEmail }), await actions.requestPasswordReset({ email: goneEmail })];
    expect(answers).toEqual([{ ok: true, data: undefined }, { ok: true, data: undefined }, { ok: true, data: undefined }]);
    await runAfter();

    const [row] = await resetRows(uid);
    expect(row).toBeTruthy();
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);
    expect(await resetRows(gone)).toHaveLength(0);

    const events = await db.select().from(schema.securityEvent).where(and(inArray(schema.securityEvent.userId, [uid, gone]), eq(schema.securityEvent.event, "password_reset_requested")));
    expect(events.find((e) => e.userId === gone)?.detail).toEqual({ sent: false, reason: "no_access" });
    expect(events.find((e) => e.userId === uid)).toBeTruthy();
  });

  it("replaces an earlier reset link and leaves a pending invite alone", async () => {
    await clearLimits();
    await db.insert(schema.verification).values({ id: `v-inv-${stamp}`, identifier: inviteIdentifier(uid), value: hashInviteToken(newInviteToken()), expiresAt: new Date(Date.now() + 3_600_000) });
    const [before] = await resetRows(uid);
    await actions.requestPasswordReset({ email: email.toUpperCase() });
    await runAfter();
    const after = await resetRows(uid);
    expect(after).toHaveLength(1);
    expect(after[0]!.value).not.toBe(before?.value);
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(uid)))).toHaveLength(1);
  });

  it("refuses a wrong or expired token and leaves the link usable", async () => {
    await clearLimits();
    const token = await resetLink(uid);
    expect(await reset(uid, `${token.slice(0, -4)}AAAA`)).toMatchObject({ ok: false, message: expect.stringMatching(/expired or was already used/) });
    expect(await resetRows(uid)).toHaveLength(1);
    // An invite token is not a reset token.
    const invite = newInviteToken();
    await db.delete(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(uid)));
    await db.insert(schema.verification).values({ id: `v-inv2-${stamp}`, identifier: inviteIdentifier(uid), value: hashInviteToken(invite), expiresAt: new Date(Date.now() + 3_600_000) });
    expect(await reset(uid, invite)).toMatchObject({ ok: false });

    const stale = await resetLink(uid, -1000);
    expect(await reset(uid, stale)).toMatchObject({ ok: false });
    expect(await db.select().from(schema.account).where(eq(schema.account.userId, uid))).toHaveLength(0);
  });

  it("sets the password, uses up the link, ends every session and trusted device, and records it", async () => {
    await clearLimits();
    await db.insert(schema.session).values([
      { id: `pr-g-${stamp}`, token: `pr-g-${stamp}`, userId: uid, app: "garage", expiresAt: new Date(Date.now() + 3_600_000) },
      { id: `pr-c-${stamp}`, token: `pr-c-${stamp}`, userId: uid, app: "console", expiresAt: new Date(Date.now() + 3_600_000) },
    ]);
    await db.insert(schema.verification).values({ id: `v-td-${stamp}`, identifier: `trust-device-pr-${stamp}`, value: uid, expiresAt: new Date(Date.now() + 3_600_000) });
    const token = await resetLink(uid);
    expect(await reset(uid, token)).toEqual({ ok: true, data: undefined });

    const [cred] = await db.select().from(schema.account).where(and(eq(schema.account.userId, uid), eq(schema.account.providerId, "credential")));
    const { auth } = await import("@bms-carvolf/core/server/auth/auth");
    expect(await (await auth.$context).password.verify({ hash: cred!.password!, password: "Reset-pass-2026" })).toBe(true);
    expect(await resetRows(uid)).toHaveLength(0);
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, uid))).toHaveLength(0);
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, `trust-device-pr-${stamp}`))).toHaveLength(0);
    // The invite link is not this flow's to use up.
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(uid)))).toHaveLength(1);

    const [event] = await db.select().from(schema.securityEvent).where(and(eq(schema.securityEvent.userId, uid), eq(schema.securityEvent.event, "password_changed")));
    expect(event?.detail).toEqual({ via: "reset_link", sessionsEnded: 2 });
    expect(JSON.stringify(event)).not.toContain(token);
    const logs = await db.select({ entityId: schema.activityLog.entityId }).from(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
    expect(logs.map((l) => l.entityId)).toContain(staffId);

    // The same link a second time does nothing.
    expect(await reset(uid, token, "Another-pass-2026")).toMatchObject({ ok: false });
  });

  it("limits requests per address, across networks", async () => {
    await clearLimits();
    const tries = [];
    for (let i = 0; i < 4; i++) tries.push(await actions.requestPasswordReset({ email: unknownEmail }));
    expect(tries.slice(0, 3).every((t) => t.ok)).toBe(true);
    expect(tries[3]).toMatchObject({ ok: false, message: expect.stringMatching(/Too many reset requests/) });
    const [counter] = await db.select().from(schema.rateLimit).where(like(schema.rateLimit.key, `%${resetEmailKey(unknownEmail)}%`));
    expect(counter?.key).not.toContain("@");
    later.length = 0;
  });
});
