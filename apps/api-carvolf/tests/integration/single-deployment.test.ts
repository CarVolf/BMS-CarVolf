import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * One CarVolf-API deployment (APP_SURFACE=api) serving the garage and the console, through the real
 * route handlers, the real Better Auth instances and the test database. What must hold: each request
 * runs as the surface its proxy marked (SURFACE_HEADER), with that surface's own secret, sessions and
 * sign-in rule, and nothing one surface issues opens the other.
 */
const current = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => current.headers,
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined }));
vi.mock("@bms-carvolf/core/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bms-carvolf/core/server/rate-limit")>()),
  limitByIp: async () => ({ allowed: true }),
  limitByUser: async () => ({ allowed: true }),
}));

const url = process.env.TEST_DATABASE_URL;
const VARS = {
  APP_SURFACE: "api",
  CONSOLE_BETTER_AUTH_SECRET: "console-only-test-secret-not-the-garage-one-0000",
  CONSOLE_APP_URL: "http://localhost:3001",
  LINK_SIGNING_SECRET: "link-signing-test-secret-shared-by-both-0000000",
  MOBILE_API_ENABLED: "true",
  CONSOLE_API_ENABLED: "true",
};
const saved = Object.fromEntries(Object.keys(VARS).map((k) => [k, process.env[k]]));

type Json = { data?: Record<string, unknown>; error?: { code: string; message: string } };
type Handler = (request: Request, route: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe.skipIf(!url)("CarVolf-API: one deployment, two surfaces kept apart (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const email = `single-${stamp}@example.test`;
  const password = `Single-deploy-${stamp}`;
  let userId = "";
  let garageId = "";
  let garageToken = "";
  const routes = {} as Record<"garageSignIn" | "garageMe" | "consoleSignIn" | "consoleMe" | "health" | "auth", Handler>;

  /** One request through a real route handler, as CarVolf-API's proxy hands it on (surface: the header it set; null: none). */
  async function send(handler: Handler, init: { surface: string | null; path: string; method?: string; body?: unknown; token?: string }) {
    const h = new Headers({ "user-agent": "CarVolf/1.0 (Android)", "x-forwarded-for": "203.0.113.9" });
    if (init.surface) h.set("x-carvolf-surface", init.surface);
    if (init.token) h.set("authorization", `Bearer ${init.token}`);
    if (init.body !== undefined) h.set("content-type", "application/json");
    current.headers = h;
    const res = await handler(new Request(`http://localhost:6003${init.path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers: h, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), { params: Promise.resolve({}) });
    return { status: res.status, json: (await res.json()) as Json };
  }

  beforeAll(async () => {
    Object.assign(process.env, VARS);
    const { authFor } = await import("@bms-carvolf/core/server/auth/auth");
    routes.garageSignIn = (await import("@/app/api/v1/auth/sign-in/route")).POST as Handler;
    routes.garageMe = (await import("@/app/api/v1/me/route")).GET as Handler;
    routes.consoleSignIn = (await import("@/app/api/console/v1/auth/sign-in/route")).POST as Handler;
    routes.consoleMe = (await import("@/app/api/console/v1/me/route")).GET as Handler;
    routes.health = (await import("@/app/api/health/route")).GET as Handler;
    routes.auth = (await import("@/app/api/auth/[...all]/route")).POST as Handler;

    userId = (await authFor("garage").api.signUpEmail({ body: { email, password, name: "Single Deploy Staff" }, headers: new Headers() })).user.id;
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
    const [g] = await db.insert(schema.garage).values({ code: `SGL${stamp}`, name: `Single Deploy Garage ${stamp}`, status: "active" }).returning();
    garageId = g!.id;
    await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true });
    const [r] = await db.insert(schema.role).values({ garageId, key: "garage_admin", name: "Garage Admin", permissions: {} }).returning();
    await db.insert(schema.staff).values({ garageId, userId, roleId: r!.id, name: "Single Deploy Staff", phone: "+919800000001", employeeCode: `EMP-${stamp}`, status: "active" });
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (userId) {
      await db.delete(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));
      await db.delete(schema.session).where(eq(schema.session.userId, userId));
      await db.delete(schema.staff).where(eq(schema.staff.userId, userId));
      await db.delete(schema.user).where(eq(schema.user.id, userId));
    }
    if (garageId) {
      await db.delete(schema.role).where(eq(schema.role.garageId, garageId));
      await db.delete(schema.branch).where(eq(schema.branch.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await pool.end();
  });

  it("answers 404 to a request that didn't come through the proxy (no surface header)", async () => {
    expect((await send(routes.health, { surface: null, path: "/api/health" })).status).toBe(404);
    expect((await send(routes.garageSignIn, { surface: null, path: "/api/v1/auth/sign-in", body: { email, password } })).status).toBe(404);
    expect((await send(routes.garageSignIn, { surface: "all", path: "/api/v1/auth/sign-in", body: { email, password } })).status).toBe(404);
  });

  it("signs garage staff in as the garage, with a garage session", async () => {
    const res = await send(routes.garageSignIn, { surface: "garage", path: "/api/v1/auth/sign-in", body: { email, password } });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    garageToken = res.json.data!.token as string;
    const rows = await db.select({ app: schema.session.app }).from(schema.session).where(eq(schema.session.userId, userId));
    expect(rows.map((r) => r.app)).toEqual(["garage"]);
    const me = await send(routes.garageMe, { surface: "garage", path: "/api/v1/me", token: garageToken });
    expect(me.status, JSON.stringify(me.json)).toBe(200);
  });

  it("never opens the console with a garage token", async () => {
    const res = await send(routes.consoleMe, { surface: "console", path: "/api/console/v1/me", token: garageToken });
    expect(res.status).toBe(401);
  });

  it("serves each API on its own surface only", async () => {
    // The garage mobile API as a console request (e.g. forwarded by the console web app): not served.
    expect((await send(routes.garageMe, { surface: "console", path: "/api/v1/me", token: garageToken })).status).toBe(404);
    // The console API as a garage request (forwarded by the garage web app): not served.
    expect((await send(routes.consoleMe, { surface: "garage", path: "/api/console/v1/me", token: garageToken })).status).toBe(404);
  });

  it("refuses garage-only staff on the console's sign-in, and leaves no console session", async () => {
    const res = await send(routes.consoleSignIn, { surface: "console", path: "/api/console/v1/auth/sign-in", body: { email, password } });
    expect(res.status).toBe(403);
    const rows = await db.select({ app: schema.session.app }).from(schema.session).where(eq(schema.session.userId, userId));
    expect(rows.map((r) => r.app)).toEqual(["garage"]);
  });

  it("records both sign-ins in the audit trail (security events are written as the request's surface)", async () => {
    const events = await db.select({ event: schema.securityEvent.event, app: schema.securityEvent.app }).from(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));
    expect(events).toContainEqual({ event: "sign_in", app: "garage" });
    expect(events).toContainEqual({ event: "sign_in_refused", app: "console" });
  });

  it("serves the web apps' forwarded paths as the plain path (handlers see the URL the client sent)", async () => {
    // Better Auth matches /api/auth/... on the request URL, so the /garage prefix must be gone.
    const web = await send(routes.auth, { surface: "garage", path: "/garage/api/auth/sign-in/email", body: { email, password } });
    expect(web.status, JSON.stringify(web.json)).toBe(200);
    const me = await send(routes.garageMe, { surface: "garage", path: "/garage/api/v1/me", token: garageToken });
    expect(me.status).toBe(200);
  });

  it("signs each surface with its own secret", async () => {
    const { authFor } = await import("@bms-carvolf/core/server/auth/auth");
    const [garage, consoleCtx] = await Promise.all([authFor("garage").$context, authFor("console").$context]);
    expect(garage.secret).not.toBe(consoleCtx.secret);
    expect(garage.authCookies.sessionToken.name).not.toBe(consoleCtx.authCookies.sessionToken.name);
    expect(new URL(consoleCtx.baseURL).origin).toBe(VARS.CONSOLE_APP_URL);
  });
});
