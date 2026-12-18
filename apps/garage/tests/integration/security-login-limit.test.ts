import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray, like, or } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Login limits (docs/security/rbac-permission-matrix.md, "Login limits"), through the real Better Auth HTTP
 * handler with its database-backed limiter, as the browser's /api/auth/* requests reach it:
 * password sign-in per IP and per account, and the two-step code step per IP and per account. Each
 * refusal must say how long to wait and carry Retry-After. Only Next's request cookies are faked.
 */
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }) }));

const url = process.env.TEST_DATABASE_URL;
const saved = { surface: process.env.APP_SURFACE, ipHeaders: process.env.TRUSTED_IP_HEADERS };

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

type Auth = (typeof import("@bms-carvolf/core/server/auth/auth"))["auth"];
type Reply = { status: number; retryAfter: number; message: string };

describe.skipIf(!url)("login limits on the garage and console sign-in (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  // A test-only address block (RFC 5737), unique per run so earlier runs' rows never interfere.
  const net = `198.51.${Number(stamp.slice(-2))}`;
  const ip = (n: number) => `${net}.${n}`;
  const email = `limit-${stamp}@example.test`;
  const password = `Limit-pass-${stamp}`;
  const keyOf = (address: string) => createHash("sha256").update(address, "utf8").digest("hex").slice(0, 40);
  const accountKey = keyOf(email);
  const strangers = Array.from({ length: 7 }, (_, i) => `nobody-${stamp}-${i}@example.test`);
  let userId = "";
  let auth: Auth;
  let explain: (typeof import("@bms-carvolf/core/server/rate-limit"))["explainAuthRateLimit"];

  /** One POST to /api/auth/<path> through Better Auth's handler and the auth route's wrapper. */
  async function post(path: string, body: unknown, from: string, cookie = ""): Promise<Reply & { res: Response }> {
    const base = new URL((await auth.$context).baseURL);
    const headers = new Headers({ "content-type": "application/json", origin: base.origin, "user-agent": "Vitest", "x-forwarded-for": from });
    if (cookie) headers.set("cookie", cookie);
    const request = new Request(`${base.origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const res = await explain(request, await auth.handler(request));
    const json = (await res.clone().json().catch(() => ({}))) as { message?: string };
    return { res, status: res.status, retryAfter: Number(res.headers.get("retry-after")), message: json.message ?? "" };
  }
  const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  beforeAll(async () => {
    process.env.TRUSTED_IP_HEADERS = "x-forwarded-for";
    process.env.APP_SURFACE = "garage";
    ({ auth } = await import("@bms-carvolf/core/server/auth/auth"));
    ({ explainAuthRateLimit: explain } = await import("@bms-carvolf/core/server/rate-limit"));
    userId = (await auth.api.signUpEmail({ body: { email, password, name: "Limit Test" }, headers: new Headers() })).user.id;
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
  });

  afterAll(async () => {
    for (const [key, value] of [["APP_SURFACE", saved.surface], ["TRUSTED_IP_HEADERS", saved.ipHeaders]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.delete(schema.rateLimit).where(or(like(schema.rateLimit.key, `${net}.%`), inArray(schema.rateLimit.key, [email, ...strangers].map((a) => `app:sign-in:account:${keyOf(a)}`))));
    await db.delete(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));
    await db.delete(schema.platformAdmin).where(eq(schema.platformAdmin.userId, userId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("garage: refuses the sixth password in a minute from one address, saying how long to wait", async () => {
    const replies: Reply[] = [];
    // Unknown addresses, so only the per-IP limit can refuse.
    for (let i = 0; i < 6; i++) replies.push(await post("/sign-in/email", { email: strangers[i], password: "Wrong-pass-1" }, ip(1)));
    expect(replies.slice(0, 5).map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    const refused = replies[5]!;
    expect(refused.status).toBe(429);
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect(refused.retryAfter).toBeLessThanOrEqual(60);
    expect(refused.message).toMatch(/^Too many sign-in attempts\. Try again in (\d+ seconds?|1 minute)\.$/);
    // Another address is unaffected.
    expect((await post("/sign-in/email", { email: strangers[6], password: "Wrong-pass-1" }, ip(2))).status).toBe(401);
  });

  it("garage: locks one account after ten tries from many addresses, even with the right password", async () => {
    for (let i = 0; i < 10; i++) expect((await post("/sign-in/email", { email, password: `Wrong-${i}-pass` }, ip(10 + i))).status).toBe(401);
    const refused = await post("/sign-in/email", { email, password }, ip(30));
    expect(refused.status).toBe(429);
    expect(refused.message).toMatch(/^Too many sign-in attempts for this account\. Try again in 1[45] minutes\.$/);
    expect(refused.retryAfter).toBeGreaterThan(14 * 60);
    expect(refused.retryAfter).toBeLessThanOrEqual(15 * 60);
    const events = await db.select({ event: schema.securityEvent.event }).from(schema.securityEvent).where(eq(schema.securityEvent.userId, userId));
    expect(events.map((e) => e.event)).toContain("sign_in_throttled");
    await db.delete(schema.rateLimit).where(like(schema.rateLimit.key, `%${accountKey}%`));
  });

  describe("console: the two-step code", () => {
    let secret = "";

    /** Password step from `from`: the challenge cookie the code step needs. */
    async function challenge(from: string): Promise<string> {
      await db.delete(schema.rateLimit).where(like(schema.rateLimit.key, `%${accountKey}%`));
      const step = await post("/sign-in/email", { email, password }, from);
      expect(step.status).toBe(200);
      return cookiesOf(step.res);
    }

    beforeAll(async () => {
      process.env.APP_SURFACE = "console";
      await db.insert(schema.platformAdmin).values({ userId, role: "super_admin", status: "active", areas: [] });
      const first = await post("/sign-in/email", { email, password }, ip(40));
      const signedIn = new Headers({ cookie: cookiesOf(first.res) });
      const enable = await auth.api.enableTwoFactor({ body: { password }, headers: signedIn });
      if (enable.method !== "totp") throw new Error("expected an authenticator (TOTP) set-up");
      secret = new URL(enable.totpURI).searchParams.get("secret")!;
      await auth.api.verifyTOTP({ body: { code: totp(secret) }, headers: signedIn });
      await db.delete(schema.session).where(eq(schema.session.userId, userId));
    });

    it("refuses the eleventh code in ten minutes from one address", async () => {
      // No challenge cookie: each is refused by the endpoint, but the limiter counts it first.
      const replies: Reply[] = [];
      for (let i = 0; i < 11; i++) replies.push(await post("/two-factor/verify-totp", { code: "000000" }, ip(50)));
      expect(replies.slice(0, 10).every((r) => r.status === 401)).toBe(true);
      expect(replies[10]!.status).toBe(429);
      expect(replies[10]!.message).toMatch(/^Too many code attempts\. Try again in 10 minutes\.$/);
      expect(replies[10]!.retryAfter).toBeGreaterThan(9 * 60);
    });

    it("locks the account's code check after five wrong codes, then says how long, even for the right code", async () => {
      const cookie = await challenge(ip(60));
      for (let i = 0; i < 5; i++) expect((await post("/two-factor/verify-totp", { code: "000000" }, ip(61 + i), cookie)).status).toBe(401);
      const refused = await post("/two-factor/verify-totp", { code: totp(secret) }, ip(70), cookie);
      expect(refused.status).toBe(429);
      expect(refused.message).toBe("Too many wrong codes. Try again in 15 minutes.");
      expect(refused.retryAfter).toBeGreaterThan(14 * 60);
      expect(refused.retryAfter).toBeLessThanOrEqual(15 * 60);
      expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual([]);

      // Once the lock has passed, a fresh sign-in with the right code goes through.
      await db.update(schema.twoFactor).set({ lockedUntil: new Date(Date.now() - 1000), failedVerificationCount: 0 }).where(eq(schema.twoFactor.userId, userId));
      const again = await challenge(ip(71));
      expect((await post("/two-factor/verify-totp", { code: totp(secret) }, ip(72), again)).status).toBe(200);
    });
  });
});
