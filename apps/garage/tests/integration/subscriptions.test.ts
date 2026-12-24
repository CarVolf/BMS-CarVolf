import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import type { GarageContext, PlatformContext } from "@bms-carvolf/core/server/auth/session";
import { provisionSchema } from "@bms-carvolf/core/features/platform/garages/schemas";
import type { LoginDirectory } from "@bms-carvolf/core/features/platform/provision";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("subscriptions (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const adminId = `sub-admin-${stamp}`;
  const emailDomain = `sub${stamp}.example.test`;
  let ctx: PlatformContext;
  let garageCtx: Pick<GarageContext, "user" | "garage" | "staff">;
  let small = "";
  let big = "";
  let garageId = "";
  let stateId = "";
  let createdState = false;
  let subs: typeof import("@bms-carvolf/core/features/platform/subscriptions");

  const directory: LoginDirectory = {
    async findByEmail(email) {
      const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
      return u ? { id: u.id, hasPassword: false } : null;
    },
    async create({ email, name }) {
      const id = `sub-${randomUUID()}`;
      await db.insert(schema.user).values({ id, email, name });
      return { id };
    },
    async remove(userId) {
      await db.delete(schema.user).where(eq(schema.user.id, userId));
    },
  };

  const live = async () => {
    const rows = await db.select().from(schema.garageSubscription).where(eq(schema.garageSubscription.garageId, garageId)).orderBy(asc(schema.garageSubscription.createdAt));
    return { rows, live: rows.filter((r) => ["trialing", "active", "past_due"].includes(r.status)) };
  };

  beforeAll(async () => {
    subs = await import("@bms-carvolf/core/features/platform/subscriptions");
    const { createGarage } = await import("@bms-carvolf/core/features/platform/provision");
    await db.insert(schema.user).values({ id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` });
    ctx = {
      user: { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` },
      mustChangePassword: false,
      mustSetUpMfa: false,
      support: false,
      supportGrant: null,
    seesAllBranches: false,
      platform: { role: "super_admin", areas: ["garages"] },
      memberships: [],
      garage: null,
      staff: null,
      branches: [],
      branch: null,
      access: null,
    };
    const [st] = await db.select({ id: schema.state.id }).from(schema.state).limit(1);
    createdState = !st;
    stateId = st?.id ?? (await db.insert(schema.state).values({ name: `Sub State ${stamp}`, code: "ZY", gstCode: "96" }).returning())[0]!.id;
    const [s, b] = await db
      .insert(schema.plan)
      .values([
        { code: `sub-free-${stamp}`, name: "Test Free", priceMonthly: 0, priceYearly: 0, maxBranches: 1, maxStaff: 1, maxVehiclesPerMonth: 25, trialDays: 0 },
        { code: `sub-biz-${stamp}`, name: "Test Business", priceMonthly: 4999_00, priceYearly: 4150_00, maxBranches: 5, maxStaff: 50, maxVehiclesPerMonth: 2500, trialDays: 14 },
      ])
      .returning();
    small = s!.id;
    big = b!.id;

    const r = await createGarage(
      db,
      ctx,
      provisionSchema.parse({
        basic: { name: "Balaji Auto Works", code: "", type: "independent", gstin: "", email: "workshop@example.test", phone: "9829012345", addressLine1: "MI Road", stateId, cityId: "", pincode: "" },
        team: {
          owner: { name: "Suresh Jain", email: `owner@${emailDomain}`, phone: "9829012345" },
          members: [
            { name: "Neha Gupta", email: `advisor@${emailDomain}`, phone: "", roleKey: "cco" },
            { name: "Ravi Kumar", email: "", phone: "", roleKey: "technician" },
          ],
        },
        plan: { planId: big, cycle: "monthly", startTrial: false, serviceIds: [] },
        preferences: { requiresApproval: false },
      }),
      directory,
    );
    if (!r.ok) throw new Error(JSON.stringify(r));
    garageId = r.result.garageId;
    const [owner] = await db.select().from(schema.staff).where(and(eq(schema.staff.garageId, garageId), like(schema.staff.employeeCode, "%_0001")));
    garageCtx = {
      user: { id: owner!.userId!, name: owner!.name, email: owner!.email! },
      garage: { id: garageId, name: "Balaji Auto Works", code: r.result.code, status: "active" },
      staff: { id: owner!.id, name: owner!.name, roleKey: "garage_admin", roleName: "Garage Admin" },
    };
  });

  afterAll(async () => {
    if (garageId) await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    if (createdState && stateId) await db.delete(schema.state).where(eq(schema.state.id, stateId));
    await db.delete(schema.plan).where(inArray(schema.plan.id, [small, big].filter(Boolean)));
    await db.delete(schema.user).where(like(schema.user.email, `%@${emailDomain}`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, adminId));
    await db.delete(schema.user).where(eq(schema.user.id, adminId));
    await pool.end();
  });

  it("refuses a downgrade while usage is over the target plan's limits, allows it within", async () => {
    await expect(db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, small, "monthly"))).rejects.toThrow(
      // The owner (Garage Admin) doesn't count: advisor + technician = 2.
      /Can't move to Test Free: the garage has 2 active staff \(limit 1\)/,
    );
    expect((await live()).live[0]!.planId).toBe(big);

    await db.update(schema.staff).set({ status: "disabled" }).where(and(eq(schema.staff.garageId, garageId), like(schema.staff.employeeCode, "%_0003")));
    const r = await db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, small, "monthly", { note: "Owner asked" }));
    expect(r.status).toBe("active");
    const { rows, live: now } = await live();
    expect(now).toHaveLength(1);
    expect(now[0]!.planId).toBe(small);
    expect(now[0]!.price).toBe(0);
    expect(rows.find((x) => x.planId === big)!.status).toBe("expired");
    await expect(db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, small, "monthly"))).rejects.toThrow(/already on/);
  });

  it("files a request when the garage asks for an upgrade, and the console can apply it", async () => {
    const r = await db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, big, "monthly"));
    expect(r.kind).toBe("requested");
    // Asking again (yearly this time) replaces the waiting request instead of adding one.
    await db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, big, "yearly"));
    const pending = await db
      .select()
      .from(schema.garageChangeRequest)
      .where(and(eq(schema.garageChangeRequest.garageId, garageId), eq(schema.garageChangeRequest.entityType, "subscription"), eq(schema.garageChangeRequest.status, "pending")));
    expect(pending).toHaveLength(1);
    expect(pending[0]!.field).toBe("plan");
    expect(pending[0]!.requestedValue).toMatchObject({ planId: big, cycle: "yearly" });
    expect((await live()).live[0]!.planId).toBe(small); // nothing changes until CarVolf acts

    // Approved through the console's approvals flow, which calls changePlan for plan requests.
    const { approveChangeRequest } = await import("@bms-carvolf/core/features/platform/approvals/service");
    await db.transaction((tx) =>
      approveChangeRequest(tx, ctx, pending[0]!.id, {
        note: "Paid by bank transfer",
        changePlan: (t, _a, g, p, c) => subs.changePlan(t, { kind: "platform", ctx }, g, p, c, { note: "Paid by bank transfer", requestId: pending[0]!.id }),
      }),
    );
    const now = (await live()).live[0]!;
    expect(now.planId).toBe(big);
    expect(now.cycle).toBe("yearly");
    expect(now.price).toBe(4150_00 * 12);
    const [done] = await db.select().from(schema.garageChangeRequest).where(eq(schema.garageChangeRequest.id, pending[0]!.id));
    expect(done!.status).toBe("approved");
  });

  it("applies a garage-side downgrade within limits immediately", async () => {
    const r = await db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, small, "monthly"));
    expect(r.kind).toBe("changed");
    expect((await live()).live[0]!.planId).toBe(small);
    await expect(db.transaction((tx) => subs.switchPlanFromGarage(tx, { ...garageCtx, garage: { ...garageCtx.garage!, id: randomUUID() } }, big, "monthly"))).rejects.toThrow(
      /own garage|no longer exists/,
    );
  });

  it("refuses a cycle the plan isn't sold on, from the console and the garage", async () => {
    await db.update(schema.plan).set({ billingCycle: "yearly", priceMonthly: null }).where(eq(schema.plan.id, big));
    try {
      const message = /Test Business is billed yearly only/;
      await expect(db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, big, "monthly"))).rejects.toThrow(message);
      await expect(db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, big, "monthly"))).rejects.toThrow(message);
      expect((await live()).live[0]!.planId).toBe(small);
      expect((await db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, big, "yearly"))).kind).toBe("requested");
    } finally {
      await db.update(schema.plan).set({ billingCycle: null, priceMonthly: 4999_00 }).where(eq(schema.plan.id, big));
    }
  });

  it("puts a garage on an infinite plan from the console only, with no price, trial or end", async () => {
    const [internal] = await db
      .insert(schema.plan)
      .values({ code: `sub-inf-${stamp}`, name: "Test Internal", billingCycle: "infinite", trialDays: 0, isPublic: false })
      .returning();
    try {
      await expect(db.transaction((tx) => subs.switchPlanFromGarage(tx, garageCtx, internal!.id, "infinite"))).rejects.toThrow(/no longer available/);
      await expect(db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, internal!.id, "monthly"))).rejects.toThrow(/is an infinite plan/);
      // A running trial isn't carried over.
      const { live: [before] } = await live();
      const ends = new Date(Date.now() + 3 * 864e5);
      await db.update(schema.garageSubscription).set({ status: "trialing", trialEndsAt: ends, currentPeriodEnd: ends }).where(eq(schema.garageSubscription.id, before!.id));
      expect((await db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, internal!.id, "infinite"))).status).toBe("active");
      const now = (await live()).live[0]!;
      expect(now).toMatchObject({ planId: internal!.id, cycle: "infinite", price: 0, trialEndsAt: null });
      expect(now.currentPeriodEnd.getUTCFullYear()).toBe(9999);
      await db.transaction((tx) => subs.changePlan(tx, { kind: "platform", ctx }, garageId, small, "monthly"));
    } finally {
      await db.delete(schema.garageSubscription).where(eq(schema.garageSubscription.planId, internal!.id));
      await db.delete(schema.plan).where(eq(schema.plan.id, internal!.id));
    }
  });

  it("extends a trial and cancels a subscription", async () => {
    await expect(db.transaction((tx) => subs.extendTrial(tx, { kind: "platform", ctx }, garageId, 7))).rejects.toThrow(/Only a running trial/);
    // Start a trial row directly to exercise the extension.
    const { live: [current] } = await live();
    const ends = new Date(Date.now() + 3 * 864e5);
    await db.update(schema.garageSubscription).set({ status: "trialing", trialEndsAt: ends, currentPeriodEnd: ends }).where(eq(schema.garageSubscription.id, current!.id));
    const r = await db.transaction((tx) => subs.extendTrial(tx, { kind: "platform", ctx }, garageId, 14));
    expect(Math.round((r.trialEndsAt.getTime() - ends.getTime()) / 864e5)).toBe(14);

    await db.transaction((tx) => subs.cancelSubscription(tx, { kind: "platform", ctx }, garageId, "Closed the workshop"));
    expect((await live()).live).toHaveLength(0);
    await expect(db.transaction((tx) => subs.cancelSubscription(tx, { kind: "platform", ctx }, garageId, "Again"))).rejects.toThrow(/no live plan/);
    const logs = await db.select({ summary: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_subscription")));
    expect(logs.map((l) => l.summary).join(" | ")).toMatch(/Cancelled Test Free/);
  });
});
