import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * Brand colour: the Super Admin console action (Super Admin plus an `active` subscription, enforced on
 * the server), the database check, and GET /api/v1/me → garage.brandColor. The session and the API
 * wrapper are faked; the action, the store and the route body run against the database.
 */
const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as null | Record<string, unknown>, platform: null as null | { role: "super_admin" | "admin"; areas: string[] } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    assertPlatform: async (area: string, opts: { superAdmin?: boolean } = {}) => {
      const p = auth.platform;
      if (!p || !p.areas.includes(area)) throw new ForbiddenError("You don't have access to do that.");
      if (opts.superAdmin && p.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
      // The same login as the garage context, standing in for a CarVolf staff user.
      return { user: auth.ctx?.user, platform: p };
    },
  };
});
vi.mock("@bms-carvolf/core/server/api/handler", async (real) => ({
  ...(await real<typeof import("@bms-carvolf/core/server/api/handler")>()),
  apiRoute: (handler: (request: Request, ctx: unknown) => Promise<Response>) => (request: Request) => handler(request, auth.ctx),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

describe.skipIf(!url)("garage brand colour (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `brand-${stamp}`;
  let garageId = "";
  let planId = "";
  let subId = "";

  const ctx = () => ({
    user: { id: userId, name: "Imran Shaikh", email: `${userId}@example.test` },
    memberships: [],
    garage: { id: garageId, name: "Brand Test Garage", code: `BR${stamp}`, status: "active" },
    branch: null,
    branches: [],
    staff: { id: "00000000-0000-7000-8000-000000000001", name: "Imran Shaikh", roleKey: "garage_admin", roleName: "Garage Admin" },
    access: { modules: ["garage_profile"], permissions: { garage_profile: ["view", "edit"] } },
  });
  const superAdmin = { role: "super_admin" as const, areas: ["garages"] };
  async function setColor(brandColor: string | null, id = garageId) {
    const { setGarageBrandColor } = await import("@bms-carvolf/core/features/platform/garages/brand-color-actions");
    return setGarageBrandColor(id, { brandColor });
  }
  const setStatus = (status: "trialing" | "active" | "past_due" | "cancelled" | "expired") =>
    db.update(schema.garageSubscription).set({ status }).where(eq(schema.garageSubscription.id, subId));
  const saved = async () => (await db.select({ c: schema.garage.brandColor }).from(schema.garage).where(eq(schema.garage.id, garageId)))[0]!.c;
  async function me() {
    const { GET } = await import("@/app/api/v1/me/route");
    const res = await (GET as unknown as (r: Request) => Promise<Response>)(new Request("http://localhost/api/v1/me"));
    return ((await res.json()) as { data: { garage: Record<string, unknown> } }).data.garage;
  }

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Imran Shaikh", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `BR${stamp}`, name: "Brand Test Garage", status: "active" }).returning();
    garageId = g!.id;
    const [p] = await db.insert(schema.plan).values({ code: `brand-${stamp}`, name: "Brand Plan" }).returning();
    planId = p!.id;
    const now = Date.now();
    const [s] = await db
      .insert(schema.garageSubscription)
      .values({ garageId, planId, status: "trialing", currentPeriodStart: new Date(now - 864e5), currentPeriodEnd: new Date(now + 30 * 864e5) })
      .returning();
    subId = s!.id;
  });

  beforeEach(() => {
    auth.ctx = ctx();
    auth.platform = superAdmin;
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    if (planId) await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it.each(["trialing", "past_due", "cancelled", "expired"] as const)("refuses to set a colour on a %s subscription", async (status) => {
    await setStatus(status);
    const r = await setColor("#E11D48");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors?.brandColor?.[0]).toMatch(/active subscription/);
    expect(await saved()).toBeNull();
  });

  it("is refused to a console Admin who isn't a Super Admin", async () => {
    await setStatus("active");
    auth.platform = { role: "admin", areas: ["garages"] };
    const r = await setColor("#E11D48");
    expect(r).toMatchObject({ ok: false, message: "Only a Super Admin can do that." });
    expect(await saved()).toBeNull();
  });

  it("is refused to garage staff, who have no console access", async () => {
    await setStatus("active");
    auth.platform = null;
    expect((await setColor("#E11D48")).ok).toBe(false);
    expect(await saved()).toBeNull();
  });

  it("rejects a malformed colour", async () => {
    await setStatus("active");
    const r = await setColor("red");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors?.brandColor).toBeDefined();
  });

  it("refuses a garage that doesn't exist, without logging anything", async () => {
    const missing = "00000000-0000-7000-8000-00000000dead";
    expect(await setColor(null, missing)).toMatchObject({ ok: false, message: "This garage no longer exists." });
    expect(await setColor(null, "not-a-uuid")).toMatchObject({ ok: false });
    expect(await db.select().from(schema.activityLog).where(eq(schema.activityLog.garageId, missing))).toEqual([]);
  });

  it("saves the colour uppercase on an active subscription and logs it in the garage's history", async () => {
    await setStatus("active");
    expect(await setColor("#e11d48")).toMatchObject({ ok: true, data: { brandColor: "#E11D48" } });
    expect(await saved()).toBe("#E11D48");
    const logs = await db.select().from(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
    const entry = logs.find((l) => l.summary === "Set brand colour to #E11D48");
    expect(entry).toMatchObject({ entityType: "garage", entityId: garageId });
  });

  it("returns garage.brandColor from /me only while the subscription is active", async () => {
    await setStatus("active");
    expect(await me()).toEqual({ id: garageId, name: "Brand Test Garage", code: `BR${stamp}`, status: "active", brandColor: "#E11D48" });
    for (const status of ["trialing", "past_due", "expired"] as const) {
      await setStatus(status);
      expect((await me()).brandColor).toBeNull();
    }
    // The lapse turned it off without clearing it: renewing brings it back.
    expect(await saved()).toBe("#E11D48");
    await setStatus("active");
    expect((await me()).brandColor).toBe("#E11D48");
  });

  it("lets a Super Admin reset to default even after the subscription lapses", async () => {
    await setStatus("past_due");
    expect(await setColor(null)).toMatchObject({ ok: true, data: { brandColor: null } });
    expect(await saved()).toBeNull();
    await setStatus("active");
    expect((await me()).brandColor).toBeNull();
  });

  it("is refused by the database when the value isn't #RRGGBB", async () => {
    const err = await db.execute(sql`update garage set brand_color = 'red' where id = ${garageId}`).then(
      () => null,
      (e: unknown) => e as { cause?: { constraint?: string } },
    );
    expect(err?.cause?.constraint).toBe("garage_brand_color_hex");
  });
});
