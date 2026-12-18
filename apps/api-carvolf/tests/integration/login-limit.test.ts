import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray, like, or } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Login limits as production serves them (docs/security/rbac-permission-matrix.md, "Login limits"):
 * the garage and console web apps forward /api/auth/* to CarVolf-API under /garage or /console, and
 * the real auth route answers with Better Auth's database-backed limiter, the per-account limits in
 * auth.ts and explainAuthRateLimit's wording. Only Next's request headers and cookie jar are faked.
 */
const current = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => current.headers,
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined, updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined }));

const url = process.env.TEST_DATABASE_URL;
const VARS = {
  APP_SURFACE: "api",
  TRUSTED_IP_HEADERS: "x-forwarded-for",
  CONSOLE_BETTER_AUTH_SECRET: "console-only-test-secret-not-the-garage-one-0000",
  CONSOLE_APP_URL: "http://localhost:3001",
};
const saved = Object.fromEntries(Object.keys(VARS).map((k) => [k, process.env[k]]));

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

type Surface = "garage" | "console";
type Handler = (request: Request, route: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Reply = { status: number; retryAfter: number; message: string; cookie: string; json: Record<string, unknown> };

describe.skipIf(!url)("CarVolf-API: login limits for the garage and console sign-in (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  // A test-only address block (RFC 5737), unique per run so earlier runs' rows never interfere.
  const net = `203.0.${Number(stamp.slice(-2)) + 100}`;
  const ip = (n: number) => `${net}.${n}`;
  const email = `apilimit-${stamp}@example.test`;
  const password = `Api-limit-${stamp}`;
  const keyOf = (address: string) => createHash("sha256").update(address, "utf8").digest("hex").slice(0, 40);
  const strangers = Array.from({ length: 12 }, (_, i) => `api-nobody-${stamp}-${i}@example.test`);
  const origins: Record<Surface, string> = { garage: process.env.BETTER_AUTH_URL ?? "http://localhost:3000", console: VARS.CONSOLE_APP_URL };
  let userId = "";
  let auth: Handler;

  /** One POST to /api/auth/<path> as the surface's web app forwards it. */
  async function post(surface: Surface, path: string, body: unknown, from: string, cookie = ""): Promise<Reply> {
    const h = new Headers({ "content-type": "application/json", origin: origins[surface], "user-agent": "Vitest", "x-forwarded-for": from, "x-carvolf-surface": surface });
    if (cookie) h.set("cookie", cookie);
    current.headers = h;
    const res = await auth(new Request(`http://localhost:6003/${surface}/api/auth${path}`, { method: "POST", headers: h, body: JSON.stringify(body) }), { params: Promise.resolve({}) });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      status: res.status,
      retryAfter: Number(res.headers.get("retry-after")),
      message: typeof json.message === "string" ? json.message : "",
      cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
      json,
    };
  }
  const clearAccountLimit = () => db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, `app:sign-in:account:${keyOf(email)}`));

  beforeAll(async () => {
    Object.assign(process.env, VARS);
    auth = (await import("@/app/api/auth/[...all]/route")).POST as Handler;
    const { authFor } = await import("@bms-carvolf/core/server/auth/auth");
    userId = (await authFor("console").api.signUpEmail({ body: { email, password, name: "API Limit Admin" }, headers: new Headers() })).user.id;
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
    await db.insert(schema.platformAdmin).values({ userId, role: "super_admin", status: "active", areas: [] });
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.delete(schema.rateLimit).where(or(like(schema.rateLimit.key, `${net}.%`), inArray(schema.rateLimit.key, [email, ...strangers].map((a) => `app:sign-in:account:${keyOf(a)}`))));
    if (userId) {
      await db.delete(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));
      await db.delete(schema.platformAdmin).where(eq(schema.platformAdmin.userId, userId));
      await db.delete(schema.user).where(eq(schema.user.id, userId));
    }
    await pool.end();
  });

  it.each([
    ["garage", 1, 0],
    ["console", 2, 6],
  ] as const)("%s: refuses the sixth password in a minute from one address, saying how long to wait", async (surface, host, first) => {
    const replies: Reply[] = [];
    for (let i = 0; i < 6; i++) replies.push(await post(surface, "/sign-in/email", { email: strangers[first + i], password: "Wrong-pass-1" }, ip(host)));
    expect(replies.slice(0, 5).map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    expect(replies[5]).toMatchObject({ status: 429, json: { code: "RATE_LIMITED" } });
    expect(replies[5]!.message).toMatch(/^Too many sign-in attempts\. Try again in (\d+ seconds?|1 minute)\.$/);
    expect(replies[5]!.retryAfter).toBeGreaterThan(0);
    expect(replies[5]!.retryAfter).toBeLessThanOrEqual(60);
  });

  it("locks one account after ten tries from many addresses, even with the right password", async () => {
    for (let i = 0; i < 10; i++) expect((await post("console", "/sign-in/email", { email, password: `Wrong-${i}-pass` }, ip(10 + i))).status).toBe(401);
    const refused = await post("console", "/sign-in/email", { email, password }, ip(30));
    expect(refused.status).toBe(429);
    expect(refused.message).toMatch(/^Too many sign-in attempts for this account\. Try again in 1[45] minutes\.$/);
    expect(refused.retryAfter).toBeGreaterThan(14 * 60);
    await clearAccountLimit();
  });

  it("console: refuses the eleventh code from one address, and locks the account after five wrong codes", async () => {
    // Set up two-step sign-in as the admin would on the web.
    const first = await post("console", "/sign-in/email", { email, password }, ip(40));
    expect(first.status).toBe(200);
    const enable = await post("console", "/two-factor/enable", { password }, ip(40), first.cookie);
    const secret = new URL(String(enable.json.totpURI)).searchParams.get("secret")!;
    expect((await post("console", "/two-factor/verify-totp", { code: totp(secret) }, ip(40), first.cookie)).status).toBe(200);
    await db.delete(schema.session).where(eq(schema.session.userId, userId));

    // Per IP: no challenge, so the endpoint refuses each; the limiter counts them first.
    const flood: Reply[] = [];
    for (let i = 0; i < 11; i++) flood.push(await post("console", "/two-factor/verify-totp", { code: "000000" }, ip(50)));
    expect(flood.slice(0, 10).every((r) => r.status === 401)).toBe(true);
    expect(flood[10]).toMatchObject({ status: 429, message: "Too many code attempts. Try again in 10 minutes." });

    // Per account: five wrong codes from five addresses, then even the right one is refused with the time left.
    await clearAccountLimit();
    const step = await post("console", "/sign-in/email", { email, password }, ip(60));
    expect(step.json.twoFactorRedirect).toBe(true);
    for (let i = 0; i < 5; i++) expect((await post("console", "/two-factor/verify-totp", { code: "000000" }, ip(61 + i), step.cookie)).status).toBe(401);
    const locked = await post("console", "/two-factor/verify-totp", { code: totp(secret) }, ip(70), step.cookie);
    expect(locked).toMatchObject({ status: 429, message: "Too many wrong codes. Try again in 15 minutes." });
    expect(locked.retryAfter).toBeGreaterThan(14 * 60);
    expect(locked.retryAfter).toBeLessThanOrEqual(15 * 60);
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual([]);
  });
});
