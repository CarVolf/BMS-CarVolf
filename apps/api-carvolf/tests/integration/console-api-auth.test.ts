import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * The CarVolf Console app's sign-in and first reads (docs/architecture/console-mobile-api.md, sections
 * 3 and 11), through the real route handlers, the real Better Auth (bearer and two-factor plugins,
 * auth.ts hooks) and the real DAL against the test database. Only Next's request headers and cookie
 * jar, cacheLife and the per-IP/per-person rate limits are faked; the per-account sign-in limit and
 * the two-factor plugin's own limits run for real.
 */
const current = vi.hoisted(() => ({ headers: new Headers(), deleted: [] as string[] }));
vi.mock("next/headers", () => ({
  headers: async () => current.headers,
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => undefined, delete: (name: string) => void current.deleted.push(name) }),
}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined }));
vi.mock("@bms-carvolf/core/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bms-carvolf/core/server/rate-limit")>()),
  limitByIp: async () => ({ allowed: true }),
  limitByUser: async () => ({ allowed: true }),
}));

const url = process.env.TEST_DATABASE_URL;
const saved = { surface: process.env.APP_SURFACE, flag: process.env.CONSOLE_API_ENABLED };

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as any authenticator app computes it. */
function totp(base32Secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of base32Secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type Json = { data?: Record<string, unknown> & { [k: string]: unknown }; error?: { code: string; message: string } };
type Handler = (request: Request, route: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe.skipIf(!url)("console app API: two-step sign-in and first reads (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const email = `capi-${stamp}@example.test`;
  const password = `Console-api-${stamp}`;
  const staffEmail = `capi-staff-${stamp}@example.test`;
  let userId = "";
  let staffUserId = "";
  let garageId = "";
  let secret = "";
  let backupCodes: string[] = [];
  let auth: (typeof import("@bms-carvolf/core/server/auth/auth"))["auth"];
  const routes = {} as Record<"signIn" | "totp" | "backup" | "signOut" | "me" | "overview" | "search" | "garage", Handler>;

  /** One request through a real route handler, as the phone sends it. */
  async function send(handler: Handler, init: { method?: string; path: string; body?: unknown; token?: string; headers?: Record<string, string>; params?: Record<string, string> }) {
    const h = new Headers({ "user-agent": "CarVolfConsole/1.0 (Android)", "x-forwarded-for": "203.0.113.7", ...init.headers });
    if (init.token) h.set("authorization", `Bearer ${init.token}`);
    if (init.body !== undefined) h.set("content-type", "application/json");
    current.headers = h;
    current.deleted = [];
    const res = await handler(new Request(`http://localhost:3000/api/console/v1${init.path}`, { method: init.method ?? "POST", headers: h, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), { params: Promise.resolve(init.params ?? {}) });
    return { status: res.status, headers: res.headers, json: (await res.json()) as Json };
  }
  const signIn = (pw = password, who = email) => send(routes.signIn, { path: "/auth/sign-in", body: { email: who, password: pw } });
  /** The per-account sign-in limit (10 in 15 minutes, auth.ts) is real here; these tests sign in more often than that. */
  const resetAccountLimit = () => db.delete(schema.rateLimit).where(like(schema.rateLimit.key, `%${createHash("sha256").update(email, "utf8").digest("hex").slice(0, 40)}%`));
  const challengeOf = async () => {
    await resetAccountLimit();
    const res = await signIn();
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.data!.challenge as string;
  };
  const sessions = () => db.select({ id: schema.session.id, app: schema.session.app }).from(schema.session).where(eq(schema.session.userId, userId));
  const trustRows = () => db.select({ id: schema.verification.id }).from(schema.verification).where(and(eq(schema.verification.value, userId), like(schema.verification.identifier, "trust-device-%")));
  const events = async () => db.select({ event: schema.securityEvent.event, detail: schema.securityEvent.detail }).from(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));

  beforeAll(async () => {
    process.env.APP_SURFACE = "console";
    process.env.CONSOLE_API_ENABLED = "true";
    ({ auth } = await import("@bms-carvolf/core/server/auth/auth"));
    routes.signIn = (await import("@/app/api/console/v1/auth/sign-in/route")).POST as Handler;
    routes.totp = (await import("@/app/api/console/v1/auth/two-factor/totp/route")).POST as Handler;
    routes.backup = (await import("@/app/api/console/v1/auth/two-factor/backup-code/route")).POST as Handler;
    routes.signOut = (await import("@/app/api/console/v1/auth/sign-out/route")).POST as Handler;
    routes.me = (await import("@/app/api/console/v1/me/route")).GET as Handler;
    routes.overview = (await import("@/app/api/console/v1/overview/route")).GET as Handler;
    routes.search = (await import("@/app/api/console/v1/garages/search/route")).POST as Handler;
    routes.garage = (await import("@/app/api/console/v1/garages/[id]/route")).GET as Handler;

    userId = (await auth.api.signUpEmail({ body: { email, password, name: "Console App Admin" }, headers: new Headers() })).user.id;
    staffUserId = (await auth.api.signUpEmail({ body: { email: staffEmail, password, name: "Garage Staff Only" }, headers: new Headers() })).user.id;
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
    await db.insert(schema.platformAdmin).values({ userId, role: "super_admin", status: "active", areas: [] });
    const [g] = await db.insert(schema.garage).values({ code: `CAPI${stamp}`, name: `Console API Test Garage ${stamp}`, status: "active" }).returning();
    garageId = g!.id;
    await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true });
  });

  afterAll(async () => {
    for (const [k, v] of [["APP_SURFACE", saved.surface], ["CONSOLE_API_ENABLED", saved.flag]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.delete(schema.branch).where(eq(schema.branch.garageId, garageId));
    await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await resetAccountLimit();
    await db.delete(schema.verification).where(and(eq(schema.verification.value, userId), like(schema.verification.identifier, "trust-device-%")));
    for (const id of [userId, staffUserId]) {
      await db.delete(schema.securityEvent).where(eq(schema.securityEvent.userId, id));
      await db.delete(schema.platformAdmin).where(eq(schema.platformAdmin.userId, id));
      await db.delete(schema.user).where(eq(schema.user.id, id));
    }
    await pool.end();
  });

  it("refuses an account without two-step sign-in, and leaves no session behind", async () => {
    const res = await signIn();
    expect(res.status).toBe(403);
    expect(res.json.error?.code).toBe("mfa_setup_required");
    expect(await sessions()).toEqual([]);
  });

  it("refuses a wrong password, and garage staff who aren't console admins", async () => {
    expect((await signIn("wrong-password")).json.error?.code).toBe("invalid_credentials");
    const staff = await signIn(password, staffEmail);
    expect(staff.status).toBe(403);
    expect(staff.json.error?.code).toBe("forbidden");
  });

  it("(set-up on the web, as the admin would do it)", async () => {
    const cookie = { value: "" };
    const take = (res: Response) => {
      cookie.value = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      return res;
    };
    take(await auth.api.signInEmail({ body: { email, password }, headers: new Headers(), asResponse: true }));
    const enable = await auth.api.enableTwoFactor({ body: { password }, headers: new Headers({ cookie: cookie.value }) });
    if (enable.method !== "totp") throw new Error("expected an authenticator (TOTP) set-up");
    secret = new URL(enable.totpURI).searchParams.get("secret")!;
    backupCodes = enable.backupCodes;
    await auth.api.verifyTOTP({ body: { code: totp(secret) }, headers: new Headers({ cookie: cookie.value }) });
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
  });

  it("password, then challenge, then code: a console token that opens /me", async () => {
    await resetAccountLimit();
    const step = await signIn();
    expect(step.status).toBe(200);
    expect(step.json.data).toMatchObject({ twoFactorRequired: true, methods: ["totp", "backup_code"] });
    expect(typeof step.json.data!.challenge).toBe("string");
    // No session until the code, and the challenge cookie never leaves for a browser.
    expect(await sessions()).toEqual([]);
    expect(current.deleted.some((n) => n.endsWith("two_factor"))).toBe(true);

    const wrong = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge: step.json.data!.challenge, code: totp(secret, Date.now() - 10 * 60_000) } });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error?.code).toBe("invalid_code");

    const done = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge: step.json.data!.challenge, code: totp(secret) } });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    const token = done.json.data!.token as string;
    expect(token).toMatch(/\./); // signed
    expect(done.json.data!.user).toMatchObject({ id: userId, email });
    expect(Date.parse(done.json.data!.absoluteExpiresAt as string) - Date.now()).toBeGreaterThan(11 * 3_600_000);
    expect(await sessions()).toEqual([{ id: expect.any(String), app: "console" }]);

    const me = await send(routes.me, { method: "GET", path: "/me", token });
    expect(me.status, JSON.stringify(me.json)).toBe(200);
    expect(me.json.data).toMatchObject({ user: { id: userId }, platform: { role: "super_admin" } });
    expect((me.json.data!.platform as { areas: string[] }).areas).toContain("garages");
    expect(me.headers.get("cache-control")).toBe("private, no-store");

    // The trail: challenge, a wrong code and the sign-in, each marked as the app's.
    const trail = await events();
    for (const event of ["mfa_challenge", "mfa_failed", "sign_in"]) expect(trail.find((e) => e.event === event)?.detail, event).toMatchObject({ client: "console_app" });
    expect(trail.some((e) => e.event === "sign_in" && (e.detail as { mfa?: string } | null)?.mfa === "totp")).toBe(true);
    // The refused sign-in before set-up is on the trail too.
    expect(trail.find((e) => e.event === "sign_in_refused")?.detail).toMatchObject({ reason: "mfa_setup_required", client: "console_app" });
    // Not asked for, so this phone isn't trusted.
    expect(done.json.data!.deviceToken).toBeUndefined();
    expect(await trustRows()).toEqual([]);
  });

  it("trust this device: an authenticator code trusts the phone, and its token replaces the code until it is renewed or forgotten", async () => {
    const done = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge: await challengeOf(), code: totp(secret), trustDevice: true } });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    const first = done.json.data!.deviceToken as string;
    expect(first).toMatch(/trust-device-/);
    expect(Date.parse(done.json.data!.deviceTrustedUntil as string) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(await trustRows()).toHaveLength(1);
    expect((await events()).find((e) => e.event === "mfa_device_trusted")?.detail).toMatchObject({ days: 30, client: "console_app" });
    // The trust cookie never leaves for a browser.
    const trustCookie = (await auth.$context).createAuthCookie("trust_device").name;
    expect(current.deleted).toContain(trustCookie);

    // Only the body field counts: the same value as a cookie still asks for a code.
    await resetAccountLimit();
    const viaCookie = await send(routes.signIn, { path: "/auth/sign-in", body: { email, password }, headers: { cookie: `${trustCookie}=${first}` } });
    expect(viaCookie.json.data).toMatchObject({ twoFactorRequired: true });

    // A wrong password is refused whatever the token.
    await resetAccountLimit();
    const wrongPassword = await send(routes.signIn, { path: "/auth/sign-in", body: { email, password: "Not-the-password-1", deviceToken: first } });
    expect(wrongPassword.json.error?.code).toBe("invalid_credentials");

    // Password and token: a session straight away, and a new token.
    await resetAccountLimit();
    const trusted = await send(routes.signIn, { path: "/auth/sign-in", body: { email, password, deviceToken: first } });
    expect(trusted.status, JSON.stringify(trusted.json)).toBe(200);
    expect(trusted.json.data).toMatchObject({ twoFactorRequired: false, user: { id: userId, email } });
    expect(trusted.json.data!.challenge).toBeUndefined();
    const second = trusted.json.data!.deviceToken as string;
    expect(second).toMatch(/trust-device-/);
    expect(second).not.toBe(first);
    expect(trusted.json.data!.token as string).toMatch(/\./); // signed
    expect(current.deleted).toContain(trustCookie);
    const me = await send(routes.me, { method: "GET", path: "/me", token: trusted.json.data!.token as string });
    expect(me.status, JSON.stringify(me.json)).toBe(200);
    expect((await events()).some((e) => e.event === "sign_in" && (e.detail as { mfa?: string } | null)?.mfa === "trusted_device")).toBe(true);
    expect(await trustRows()).toHaveLength(1);

    // The renewed-away token, a malformed one and a null all mean a code.
    for (const deviceToken of [first, "x; better-auth.session_token=y", null]) {
      await resetAccountLimit();
      const res = await send(routes.signIn, { path: "/auth/sign-in", body: { email, password, deviceToken } });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      expect(res.json.data, String(deviceToken)).toMatchObject({ twoFactorRequired: true });
    }

    // A backup code never trusts the phone, whatever the app asks.
    const backup = await send(routes.backup, { path: "/auth/two-factor/backup-code", body: { challenge: await challengeOf(), code: backupCodes[1]!, trustDevice: true } });
    expect(backup.status, JSON.stringify(backup.json)).toBe(200);
    expect(backup.json.data!.deviceToken).toBeUndefined();
    expect(await trustRows()).toHaveLength(1);

    // Losing the console (disabled, two-step reset, password change) forgets the phone: a code again.
    const { forgetTrustedDevices } = await import("@bms-carvolf/core/server/auth/revoke");
    expect(await forgetTrustedDevices(db as never, [userId])).toBe(1);
    await resetAccountLimit();
    const forgotten = await send(routes.signIn, { path: "/auth/sign-in", body: { email, password, deviceToken: second } });
    expect(forgotten.json.data).toMatchObject({ twoFactorRequired: true });
  });

  it("a challenge works once", async () => {
    const challenge = await challengeOf();
    expect((await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).status).toBe(200);
    const again = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } });
    expect(again.json.error?.code).toBe("challenge_expired");
    const forged = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge: "x; better-auth.session_token=y", code: "123456" } });
    expect(forged.json.error?.code).toBe("challenge_expired");
  });

  it("a backup code works once", async () => {
    const code = backupCodes[0]!;
    const first = await send(routes.backup, { path: "/auth/two-factor/backup-code", body: { challenge: await challengeOf(), code } });
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const second = await send(routes.backup, { path: "/auth/two-factor/backup-code", body: { challenge: await challengeOf(), code } });
    expect(second.json.error?.code).toBe("invalid_code");
    expect((await events()).some((e) => e.event === "mfa_backup_code_used")).toBe(true);
  });

  it("reads the overview and garages with the token, and never with a cookie", async () => {
    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;

    const overview = await send(routes.overview, { method: "GET", path: "/overview", token });
    expect(overview.status, JSON.stringify(overview.json)).toBe(200);
    expect(overview.json.data!.garages).toBeTruthy();

    const list = await send(routes.search, { path: "/garages/search", token, body: { q: `CAPI${stamp}`, withSummary: true } });
    expect(list.status, JSON.stringify(list.json)).toBe(200);
    const items = list.json.data!.items as { id: string; code: string; ownerName: string | null }[];
    expect(items.map((i) => i.id)).toEqual([garageId]);
    expect(items[0]).not.toHaveProperty("ownerEmail");
    expect(list.json.data!.stats).toBeTruthy();

    const one = await send(routes.garage, { method: "GET", path: `/garages/${garageId}`, token, params: { id: garageId } });
    expect(one.status, JSON.stringify(one.json)).toBe(200);
    expect(one.json.data).toMatchObject({ id: garageId, code: `CAPI${stamp}`, branches: [{ code: "MAIN", isPrimary: true }] });
    const missing = await send(routes.garage, { method: "GET", path: "/garages/0190a3f0-0000-7000-8000-000000000009", token, params: { id: "0190a3f0-0000-7000-8000-000000000009" } });
    expect(missing.status).toBe(404);

    // The same session as a cookie, no bearer: refused.
    const cookieOnly = await send(routes.me, { method: "GET", path: "/me", headers: { cookie: `better-auth.session_token=${token}` } });
    expect(cookieOnly.status).toBe(401);

    // An Admin without the garages area: /me works, garages don't.
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["plans"] }).where(eq(schema.platformAdmin.userId, userId));
    expect((await send(routes.me, { method: "GET", path: "/me", token })).status).toBe(200);
    expect((await send(routes.search, { path: "/garages/search", token, body: {} })).status).toBe(403);
    expect((await send(routes.garage, { method: "GET", path: `/garages/${garageId}`, token, params: { id: garageId } })).status).toBe(403);
    // Disabled: the next call fails.
    await db.update(schema.platformAdmin).set({ status: "disabled" }).where(eq(schema.platformAdmin.userId, userId));
    expect((await send(routes.me, { method: "GET", path: "/me", token })).status).toBe(403);
    await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [], status: "active" }).where(eq(schema.platformAdmin.userId, userId));
  });

  it("reads every console area with the area's check, and leaves contact details out", async () => {
    // [area, route, method, body]: each read route under /api/console/v1 beyond the garages.
    const areaRoutes: [string, () => Promise<Record<string, unknown>>, "GET" | "POST", unknown][] = [
      ["approvals", () => import("@/app/api/console/v1/approvals/search/route"), "POST", {}],
      ["plans", () => import("@/app/api/console/v1/plans/route"), "GET", undefined],
      ["plans", () => import("@/app/api/console/v1/plans/subscriptions/search/route"), "POST", { status: "live" }],
      ["features", () => import("@/app/api/console/v1/features/route"), "GET", undefined],
      ["admins", () => import("@/app/api/console/v1/admins/search/route"), "POST", { withSummary: true }],
      ["branding", () => import("@/app/api/console/v1/branding/route"), "GET", undefined],
      ["locations", () => import("@/app/api/console/v1/master/locations/search/route"), "POST", { kind: "states", withSummary: true }],
      ["vehicle_master", () => import("@/app/api/console/v1/master/vehicles/search/route"), "POST", { kind: "makes", withSummary: true }],
      ["parts_master", () => import("@/app/api/console/v1/master/parts/search/route"), "POST", { kind: "inventory", withSummary: true }],
      ["service_master", () => import("@/app/api/console/v1/master/services/route"), "GET", undefined],
    ];
    const loaded = await Promise.all(areaRoutes.map(async ([area, load, method, body]) => ({ area, method, body, handler: (await load())[method] as Handler })));
    const call = (r: (typeof loaded)[number], token: string) => send(r.handler, { method: r.method, path: "/", token, body: r.body });

    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;

    for (const r of loaded) {
      const res = await call(r, token);
      expect(res.status, `${r.area} ${r.method}: ${JSON.stringify(res.json)}`).toBe(200);
    }
    const admins = await call(loaded.find((r) => r.area === "admins")!, token);
    const me = (admins.json.data!.items as Record<string, unknown>[]).find((a) => a.name === "Console App Admin");
    expect(me).toMatchObject({ role: "super_admin", status: "active" });
    for (const key of ["email", "phone", "recoveryEmail", "userId", "hasPassword", "twoFactorEnabled", "dateOfBirth"]) expect(me).not.toHaveProperty(key);
    const features = await send(((await import("@/app/api/console/v1/features/garages/[id]/route")).GET) as Handler, { method: "GET", path: "/", token, params: { id: garageId } });
    expect(features.status, JSON.stringify(features.json)).toBe(200);
    expect(JSON.stringify(features.json)).not.toContain("updatedBy");
    const badKind = await call({ ...loaded.find((r) => r.area === "locations")!, body: { kind: "garages" } }, token);
    expect(badKind.status).toBe(422);

    // An Admin with only Plans: the plans reads work, every other area is refused before its query runs.
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["plans"] }).where(eq(schema.platformAdmin.userId, userId));
    try {
      for (const r of loaded) expect((await call(r, token)).status, r.area).toBe(r.area === "plans" ? 200 : 403);
    } finally {
      await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, userId));
    }
  });

  it("approves and rejects change requests and sets garage status through the web's actions, each write recorded", async () => {
    const w = {
      approveRequest: (await import("@/app/api/console/v1/approvals/[id]/approve/route")).POST as Handler,
      rejectRequest: (await import("@/app/api/console/v1/approvals/[id]/reject/route")).POST as Handler,
      approveGarage: (await import("@/app/api/console/v1/garages/[id]/approve/route")).POST as Handler,
      status: (await import("@/app/api/console/v1/garages/[id]/status/route")).POST as Handler,
    };
    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;
    const at = (id: string, tail: string) => ({ path: `/garages/${id}/${tail}`, token, params: { id } });
    const statusOf = async () => (await db.select({ status: schema.garage.status, name: schema.garage.name }).from(schema.garage).where(eq(schema.garage.id, garageId)))[0]!;

    // Status: blocking needs a reason (422), then suspend and activate.
    expect((await send(w.status, { ...at(garageId, "status"), body: { status: "suspended" } })).status).toBe(422);
    const suspended = await send(w.status, { ...at(garageId, "status"), body: { status: "suspended", reason: "Console app test" } });
    expect(suspended.status, JSON.stringify(suspended.json)).toBe(200);
    expect((await statusOf()).status).toBe("suspended");
    expect((await send(w.status, { ...at(garageId, "status"), body: { status: "active" } })).status).toBe(200);
    expect((await statusOf()).status).not.toBe("suspended");
    expect((await send(w.status, { ...at("not-a-garage", "status"), body: { status: "active" } })).status).toBe(404);

    // Approve: a live garage isn't waiting (409); a pending one is approved.
    expect((await send(w.approveGarage, at(garageId, "approve"))).status).toBe(409);
    await db.update(schema.garage).set({ status: "pending" }).where(eq(schema.garage.id, garageId));
    const approved = await send(w.approveGarage, at(garageId, "approve"));
    expect(approved.status, JSON.stringify(approved.json)).toBe(200);
    expect((await statusOf()).status).not.toBe("pending");

    // Change requests: rejecting needs a note; approving applies the value once.
    const file = async (requested: string) =>
      (await db.insert(schema.garageChangeRequest).values({ garageId, entityType: "garage", entityId: garageId, field: "name", currentValue: (await statusOf()).name, requestedValue: requested, requestedBy: userId }).returning())[0]!.id;
    const req = (id: string, tail: string) => ({ path: `/approvals/${id}/${tail}`, token, params: { id } });
    const first = await file(`Rejected Name ${stamp}`);
    expect((await send(w.rejectRequest, { ...req(first, "reject"), body: {} })).status).toBe(422);
    expect((await send(w.rejectRequest, { ...req(first, "reject"), body: { note: "Not the registered name" } })).status).toBe(200);
    const second = await file(`Approved Name ${stamp}`);
    const ok = await send(w.approveRequest, { ...req(second, "approve"), body: { note: "Matches the certificate" } });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect((await statusOf()).name).toBe(`Approved Name ${stamp}`);
    expect((await send(w.approveRequest, { ...req(second, "approve"), body: {} })).status).toBe(409);
    expect((await send(w.approveRequest, { ...req("nope", "approve"), body: {} })).status).toBe(404);

    // Stale: the name changed after the request was filed. Refused with fieldErrors.stale until acknowledged.
    const stale = (await db.insert(schema.garageChangeRequest).values({ garageId, entityType: "garage", entityId: garageId, field: "name", currentValue: `Old Name ${stamp}`, requestedValue: `Stale Name ${stamp}`, requestedBy: userId }).returning())[0]!.id;
    const refused = await send(w.approveRequest, { ...req(stale, "approve"), body: {} });
    expect(refused.status, JSON.stringify(refused.json)).toBe(422);
    expect((refused.json.error as unknown as { fieldErrors: Record<string, string[]> }).fieldErrors.stale).toBeTruthy();
    expect((await send(w.approveRequest, { ...req(stale, "approve"), body: { acknowledgeStale: true } })).status).toBe(200);
    expect((await statusOf()).name).toBe(`Stale Name ${stamp}`);

    // Each write says it came from the phone, by route pattern, never the body.
    const writes = (await events()).filter((e) => e.event === "console_api_write").map((e) => e.detail as { route: string; status: number });
    expect(writes).toEqual(expect.arrayContaining([
      expect.objectContaining({ route: "/garages/[id]/status", status: 200 }),
      expect.objectContaining({ route: "/approvals/[id]/approve", status: 200 }),
    ]));
    expect(JSON.stringify(writes)).not.toContain("Console app test");

    // An Admin with only Plans can't make these changes.
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["plans"] }).where(eq(schema.platformAdmin.userId, userId));
    try {
      expect((await send(w.status, { ...at(garageId, "status"), body: { status: "suspended", reason: "x" } })).status).toBe(403);
      expect((await send(w.approveRequest, { ...req(second, "approve"), body: {} })).status).toBe(403);
    } finally {
      await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, userId));
    }
    expect((await statusOf()).status).not.toBe("suspended");
  });

  it("adds, edits and deletes states and cities through the web's actions; deletes are Super Admin only", async () => {
    const states = (await import("@/app/api/console/v1/master/locations/states/route")) as unknown as Record<string, Handler>;
    const state = (await import("@/app/api/console/v1/master/locations/states/[id]/route")) as unknown as Record<string, Handler>;
    const cities = (await import("@/app/api/console/v1/master/locations/cities/route")) as unknown as Record<string, Handler>;
    const city = (await import("@/app/api/console/v1/master/locations/cities/[id]/route")) as unknown as Record<string, Handler>;
    const search = (await import("@/app/api/console/v1/master/locations/search/route")).POST as Handler;
    // A test state no seed uses; a run that failed before cleaning up leaves it behind.
    const leftover = await db.select({ id: schema.state.id }).from(schema.state).where(eq(schema.state.code, "ZZ"));
    for (const { id } of leftover) {
      await db.delete(schema.city).where(eq(schema.city.stateId, id));
      await db.delete(schema.state).where(eq(schema.state.id, id));
    }
    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;
    const S = "/master/locations/states";
    const C = "/master/locations/cities";
    const at = (base: string, id: string, body?: unknown) => ({ path: `${base}/${id}`, token, params: { id }, body });
    let stateId = "";
    let cityId = "";
    try {
      // Field errors come back under each field.
      const bad = await send(states.POST!, { path: S, token, body: { name: "", code: "Z", gstCode: "100", isUnionTerritory: false } });
      expect(bad.status).toBe(422);
      expect(Object.keys((bad.json.error as unknown as { fieldErrors: Record<string, string[]> }).fieldErrors)).toEqual(expect.arrayContaining(["name", "code", "gstCode"]));

      const added = await send(states.POST!, { path: S, token, body: { name: `Test State ${stamp}`, code: "zz", gstCode: "98", isUnionTerritory: false } });
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      stateId = (added.json.data as { id: string }).id;
      expect((await send(states.POST!, { path: S, token, body: { name: `Test State ${stamp}`, code: "ZZ", gstCode: "98", isUnionTerritory: false } })).status).not.toBe(201);
      expect((await send(state.PUT!, at(S, stateId, { name: `Test UT ${stamp}`, code: "ZZ", gstCode: "98", isUnionTerritory: true }))).status).toBe(200);
      const picker = await send(states.GET!, { method: "GET", path: S, token });
      expect(picker.json.data!.items).toEqual(expect.arrayContaining([{ id: stateId, name: `Test UT ${stamp}` }]));

      const addedCity = await send(cities.POST!, { path: C, token, body: { stateId, name: `Test City ${stamp}` } });
      expect(addedCity.status, JSON.stringify(addedCity.json)).toBe(201);
      cityId = (addedCity.json.data as { id: string }).id;
      expect((await send(city.PUT!, at(C, cityId, { stateId, name: `Test Town ${stamp}` }))).status).toBe(200);

      // The search gives the raw values an edit form needs.
      const found = await send(search, { path: "/master/locations/search", token, body: { kind: "states", q: `Test UT ${stamp}` } });
      expect(found.json.data!.items).toEqual([expect.objectContaining({ id: stateId, values: { name: `Test UT ${stamp}`, code: "ZZ", gstCode: "98", isUnionTerritory: true } })]);
      const foundCity = await send(search, { path: "/master/locations/search", token, body: { kind: "cities", q: `Test Town ${stamp}` } });
      expect(foundCity.json.data!.items).toEqual([expect.objectContaining({ id: cityId, values: { stateId, name: `Test Town ${stamp}` } })]);

      // An Admin with Locations adds and edits, but deleting is Super Admin only (the RBAC matrix).
      await db.update(schema.platformAdmin).set({ role: "admin", areas: ["locations"] }).where(eq(schema.platformAdmin.userId, userId));
      try {
        expect((await send(city.PUT!, at(C, cityId, { stateId, name: `Test Town ${stamp}` }))).status).toBe(200);
        expect((await send(city.DELETE!, { ...at(C, cityId), method: "DELETE" })).status).toBe(403);
        expect((await send(state.DELETE!, { ...at(S, stateId), method: "DELETE" })).status).toBe(403);
      } finally {
        await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, userId));
      }

      // In use by a garage branch: refused with the action's reason. Force delete stays on the web.
      await db.update(schema.branch).set({ cityId, stateId }).where(eq(schema.branch.garageId, garageId));
      const inUse = await send(city.DELETE!, { ...at(C, cityId), method: "DELETE", body: { force: true } });
      expect(inUse.status, JSON.stringify(inUse.json)).toBe(409);
      expect(inUse.json.error?.message).toContain("use it");
      expect((await send(state.DELETE!, { ...at(S, stateId), method: "DELETE" })).status).toBe(409);
      await db.update(schema.branch).set({ cityId: null, stateId: null }).where(eq(schema.branch.garageId, garageId));

      expect((await send(city.DELETE!, { ...at(C, cityId), method: "DELETE" })).status).toBe(200);
      expect((await send(city.DELETE!, { ...at(C, cityId), method: "DELETE" })).status).toBe(409);
      expect((await send(state.DELETE!, { ...at(S, stateId), method: "DELETE" })).status).toBe(200);
      expect((await send(state.PUT!, at(S, "not-a-state", {}))).status).toBe(404);
      stateId = "";

      const writes = (await events()).filter((e) => e.event === "console_api_write").map((e) => (e.detail as { route: string }).route);
      expect(writes).toEqual(expect.arrayContaining(["/master/locations/states", "/master/locations/states/[id]", "/master/locations/cities", "/master/locations/cities/[id]"]));
    } finally {
      await db.update(schema.branch).set({ cityId: null, stateId: null }).where(eq(schema.branch.garageId, garageId));
      if (stateId) {
        await db.delete(schema.city).where(eq(schema.city.stateId, stateId));
        await db.delete(schema.state).where(eq(schema.state.id, stateId));
      }
    }
  });

  it("adds, edits and deletes part categories and brands through the web's actions; deletes are Super Admin only", async () => {
    const categories = (await import("@/app/api/console/v1/master/parts/categories/route")) as unknown as Record<string, Handler>;
    const category = (await import("@/app/api/console/v1/master/parts/categories/[id]/route")) as unknown as Record<string, Handler>;
    const brands = (await import("@/app/api/console/v1/master/parts/brands/route")) as unknown as Record<string, Handler>;
    const brand = (await import("@/app/api/console/v1/master/parts/brands/[id]/route")) as unknown as Record<string, Handler>;
    const search = (await import("@/app/api/console/v1/master/parts/search/route")).POST as Handler;
    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;
    const C = "/master/parts/categories";
    const B = "/master/parts/brands";
    const at = (base: string, id: string, body?: unknown) => ({ path: `${base}/${id}`, token, params: { id }, body });
    const partNumber = `TEST-PART-${stamp}`;
    let categoryId = "";
    let brandId = "";
    try {
      // Field errors come back under each field.
      const bad = await send(categories.POST!, { path: C, token, body: { name: "", hsnCode: "12", defaultTaxRate: "1700" } });
      expect(bad.status).toBe(422);
      expect(Object.keys((bad.json.error as unknown as { fieldErrors: Record<string, string[]> }).fieldErrors)).toEqual(expect.arrayContaining(["name", "hsnCode", "defaultTaxRate"]));

      const added = await send(categories.POST!, { path: C, token, body: { name: `Test Category ${stamp}`, hsnCode: "8708", defaultTaxRate: "1800" } });
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      categoryId = (added.json.data as { id: string }).id;
      expect((await send(categories.POST!, { path: C, token, body: { name: `Test Category ${stamp}`, hsnCode: "", defaultTaxRate: "" } })).status).not.toBe(201);
      expect((await send(category.PUT!, at(C, categoryId, { name: `Test Filters ${stamp}`, hsnCode: "", defaultTaxRate: "2800" }))).status).toBe(200);

      const addedBrand = await send(brands.POST!, { path: B, token, body: { name: `Test Brand ${stamp}`, isOem: false } });
      expect(addedBrand.status, JSON.stringify(addedBrand.json)).toBe(201);
      brandId = (addedBrand.json.data as { id: string }).id;
      expect((await send(brand.PUT!, at(B, brandId, { name: `Test OEM ${stamp}`, isOem: true }))).status).toBe(200);

      // The search gives the raw values an edit form needs, the tax rate as the form sends it.
      const found = await send(search, { path: "/master/parts/search", token, body: { kind: "categories", q: `Test Filters ${stamp}` } });
      expect(found.json.data!.items).toEqual([expect.objectContaining({ id: categoryId, values: { name: `Test Filters ${stamp}`, hsnCode: null, defaultTaxRate: "2800" } })]);
      const foundBrand = await send(search, { path: "/master/parts/search", token, body: { kind: "brands", q: `Test OEM ${stamp}` } });
      expect(foundBrand.json.data!.items).toEqual([expect.objectContaining({ id: brandId, values: { name: `Test OEM ${stamp}`, isOem: true } })]);

      // An Admin with Parts adds and edits, but deleting is Super Admin only (the RBAC matrix).
      await db.update(schema.platformAdmin).set({ role: "admin", areas: ["parts_master"] }).where(eq(schema.platformAdmin.userId, userId));
      try {
        expect((await send(brand.PUT!, at(B, brandId, { name: `Test OEM ${stamp}`, isOem: true }))).status).toBe(200);
        expect((await send(brand.DELETE!, { ...at(B, brandId), method: "DELETE" })).status).toBe(403);
        expect((await send(category.DELETE!, { ...at(C, categoryId), method: "DELETE" })).status).toBe(403);
      } finally {
        await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, userId));
      }

      // A garage's part uses both: refused with the action's reason. Force delete stays on the web.
      await db.insert(schema.part).values({ garageId, partNumber, name: `Test Part ${stamp}`, sellingPrice: 0, categoryId, brandId });
      const inUse = await send(category.DELETE!, { ...at(C, categoryId), method: "DELETE", body: { force: true } });
      expect(inUse.status, JSON.stringify(inUse.json)).toBe(409);
      expect(inUse.json.error?.message).toContain("so it stays");
      expect((await send(brand.DELETE!, { ...at(B, brandId), method: "DELETE" })).status).toBe(409);
      await db.delete(schema.part).where(eq(schema.part.partNumber, partNumber));

      expect((await send(category.DELETE!, { ...at(C, categoryId), method: "DELETE" })).status).toBe(200);
      expect((await send(category.DELETE!, { ...at(C, categoryId), method: "DELETE" })).status).toBe(409);
      expect((await send(brand.DELETE!, { ...at(B, brandId), method: "DELETE" })).status).toBe(200);
      expect((await send(category.PUT!, at(C, "not-a-category", {}))).status).toBe(404);
      categoryId = "";
      brandId = "";

      const writes = (await events()).filter((e) => e.event === "console_api_write").map((e) => (e.detail as { route: string }).route);
      expect(writes).toEqual(expect.arrayContaining(["/master/parts/categories", "/master/parts/categories/[id]", "/master/parts/brands", "/master/parts/brands/[id]"]));
    } finally {
      await db.delete(schema.part).where(eq(schema.part.partNumber, partNumber));
      if (categoryId) await db.delete(schema.partCategoryMaster).where(eq(schema.partCategoryMaster.id, categoryId));
      if (brandId) await db.delete(schema.partBrandMaster).where(eq(schema.partBrandMaster.id, brandId));
    }
  });

  it("switches a garage's features on, off and back to its plan; every garage only when asked outright", async () => {
    const one = (await import("@/app/api/console/v1/features/garages/[id]/route")).POST as Handler;
    const every = (await import("@/app/api/console/v1/features/route")).POST as Handler;
    const { TOGGLEABLE } = await import("@bms-carvolf/core/features/platform/features/queries");
    const key = TOGGLEABLE[0]!;
    const challenge = await challengeOf();
    const token = (await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string;
    const at = (id: string) => ({ path: `/features/garages/${id}`, token, params: { id } });
    const override = async () =>
      (await db.select().from(schema.garageModuleOverride).where(and(eq(schema.garageModuleOverride.garageId, garageId), eq(schema.garageModuleOverride.moduleKey, key))))[0];

    // On and off need a reason; unknown and always-on modules are refused by the web's schema.
    expect((await send(one, { ...at(garageId), body: { moduleKeys: [key], target: "off" } })).status).toBe(422);
    expect((await send(one, { ...at(garageId), body: { moduleKeys: ["not_a_module"], target: "off", reason: "Console app test" } })).status).toBe(422);
    expect((await send(one, { ...at(garageId), body: { moduleKeys: [], target: "plan" } })).status).toBe(422);
    expect((await send(one, { ...at("not-a-garage"), body: { moduleKeys: [key], target: "plan" } })).status).toBe(404);

    // Against the plan writes an override; back to what the plan gives removes it (as few overrides as possible).
    const read = (await import("@/app/api/console/v1/features/garages/[id]/route")).GET as Handler;
    const modules = (await send(read, { method: "GET", ...at(garageId) })).json.data!.modules as { key: string; planDefault: boolean }[];
    const planOn = modules.find((m) => m.key === key)!.planDefault;
    const against = planOn ? "off" : "on";
    const changed = await send(one, { ...at(garageId), body: { moduleKeys: [key], target: against, reason: "Console app test" } });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    expect(await override()).toMatchObject({ enabled: !planOn, reason: "Console app test" });
    expect(((await send(one, { ...at(garageId), body: { moduleKeys: [key], target: against, reason: "Console app test" } })).json as { message?: string }).message).toMatch(/Nothing to change/);
    expect((await send(one, { ...at(garageId), body: { moduleKeys: [key], target: planOn ? "on" : "off", reason: "Console app test" } })).status).toBe(200);
    expect(await override()).toBeUndefined();
    expect((await send(one, { ...at(garageId), body: { moduleKeys: [key], target: against, reason: "Console app test" } })).status).toBe(200);
    const plan = await send(one, { ...at(garageId), body: { moduleKeys: [key], target: "plan" } });
    expect(plan.status, JSON.stringify(plan.json)).toBe(200);
    expect(await override()).toBeUndefined();

    // Every garage: refused unless allGarages is true, and validated like one garage. (The change itself is the
    // web's action, tested there; running it here would touch other tests' garages.)
    expect((await send(every, { path: "/features", token, body: { moduleKeys: [key], target: "off", reason: "Console app test" } })).status).toBe(400);
    expect((await send(every, { path: "/features", token, body: { allGarages: "true", moduleKeys: [key], target: "plan" } })).status).toBe(400);
    expect((await send(every, { path: "/features", token, body: { allGarages: true, moduleKeys: [key], target: "off" } })).status).toBe(422);

    const writes = (await events()).filter((e) => e.event === "console_api_write").map((e) => e.detail as { route: string; status: number });
    expect(writes).toEqual(expect.arrayContaining([expect.objectContaining({ route: "/features/garages/[id]", status: 200 })]));

    // An Admin with only Plans can't switch features.
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["plans"] }).where(eq(schema.platformAdmin.userId, userId));
    try {
      expect((await send(one, { ...at(garageId), body: { moduleKeys: [key], target: "off", reason: "Console app test" } })).status).toBe(403);
      expect((await send(every, { path: "/features", token, body: { allGarages: true, moduleKeys: [key], target: "off", reason: "Console app test" } })).status).toBe(403);
    } finally {
      await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, userId));
    }
    expect(await override()).toBeUndefined();
  });

  it("signs out this session only; the token stops working", async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const challenge = await challengeOf();
      tokens.push((await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge, code: totp(secret) } })).json.data!.token as string);
    }
    expect((await send(routes.signOut, { path: "/auth/sign-out", token: tokens[0] })).status).toBe(200);
    expect((await send(routes.me, { method: "GET", path: "/me", token: tokens[0] })).status).toBe(401);
    expect((await send(routes.me, { method: "GET", path: "/me", token: tokens[1] })).status).toBe(200);
  });

  it("locks the code check after five wrong codes in a row", async () => {
    let last = { status: 0, json: {} as Json, headers: new Headers() };
    for (let i = 0; i < 6; i++) {
      last = await send(routes.totp, { path: "/auth/two-factor/totp", body: { challenge: await challengeOf(), code: "000000" } });
    }
    expect(last.status).toBe(429);
    expect(last.json.error?.code).toBe("mfa_locked");
    expect(last.headers.get("retry-after")).toBe("900");
  });
});
