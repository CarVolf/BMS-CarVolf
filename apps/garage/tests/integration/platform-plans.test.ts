import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { ALWAYS_ON } from "@bms-carvolf/config/modules";
import { neverEnds } from "@bms-carvolf/core/features/subscription/rules";

const url = process.env.TEST_DATABASE_URL;

// Console actions call assertPlatform; the test decides who is signed in (same rules as the DAL).
const auth = vi.hoisted(() => ({ ctx: null as null | { user: { id: string; name: string; email: string }; platform: { role: "super_admin" | "admin"; areas: string[] } | null } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  return {
    ForbiddenError,
    assertPlatform: async (area?: string, opts: { superAdmin?: boolean } = {}) => {
      const ctx = auth.ctx;
      if (!ctx?.platform) throw new ForbiddenError();
      if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
      if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
      return ctx;
    },
  };
});

describe.skipIf(!url)("platform plans and garage features (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const superId = `pln-super-${stamp}`;
  const adminId = `pln-admin-${stamp}`;
  const staffUserId = `pln-staff-${stamp}`;
  const code = `t${stamp}`;
  let planId = "";
  let garageId = "";
  let addonId = "";

  let plans: typeof import("@bms-carvolf/core/features/platform/plans/actions");
  let planQueries: typeof import("@bms-carvolf/core/features/platform/plans/queries");
  let oldPlanId = "";
  let features: typeof import("@bms-carvolf/core/features/platform/features/actions");
  let featureQueries: typeof import("@bms-carvolf/core/features/platform/features/queries");

  const asSuper = () => (auth.ctx = { user: { id: superId, name: "Neha CarVolf", email: `${superId}@example.test` }, platform: { role: "super_admin", areas: ["plans", "features", "garages"] } });
  const asAdmin = () => (auth.ctx = { user: { id: adminId, name: "Arjun CarVolf", email: `${adminId}@example.test` }, platform: { role: "admin", areas: ["plans", "features"] } });
  const planForm = (over: Record<string, unknown> = {}) => ({
    code,
    name: `Test Plan ${stamp}`,
    description: "",
    billingCycle: "yearly" as "monthly" | "yearly" | "",
    priceMonthly: "",
    priceYearly: "2490",
    maxBranches: "1",
    maxStaff: "3",
    maxVehiclesPerMonth: "",
    trialDays: "14",
    sortOrder: "50",
    isPopular: false,
    isPublic: false,
    isActive: true,
    ...over,
  });
  const planRow = async () => (await db.select().from(schema.plan).where(eq(schema.plan.id, planId)))[0]!;
  const planKeys = async () => (await db.select({ k: schema.planModule.moduleKey }).from(schema.planModule).where(eq(schema.planModule.planId, planId))).map((r) => r.k).sort();

  beforeAll(async () => {
    plans = await import("@bms-carvolf/core/features/platform/plans/actions");
    planQueries = await import("@bms-carvolf/core/features/platform/plans/queries");
    features = await import("@bms-carvolf/core/features/platform/features/actions");
    featureQueries = await import("@bms-carvolf/core/features/platform/features/queries");
    await db.insert(schema.user).values([
      { id: superId, name: "Neha CarVolf", email: `${superId}@example.test` },
      { id: adminId, name: "Arjun CarVolf", email: `${adminId}@example.test` },
      { id: staffUserId, name: "Imran Khan", email: `${staffUserId}@example.test` },
    ]);
  });

  afterAll(async () => {
    if (garageId) await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    if (oldPlanId) await db.delete(schema.plan).where(eq(schema.plan.id, oldPlanId));
    if (addonId) {
      await db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "addon"), eq(schema.activityLog.entityId, addonId)));
      await db.delete(schema.addon).where(eq(schema.addon.id, addonId));
    }
    if (planId) {
      await db.delete(schema.activityLog).where(and(inArray(schema.activityLog.entityType, ["plan", "plan_module", "plan_addon"]), eq(schema.activityLog.entityId, planId)));
      await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    }
    await db.delete(schema.user).where(inArray(schema.user.id, [superId, adminId, staffUserId]));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("lets a Super Admin create a plan and refuses pricing edits from an Admin", async () => {
    asSuper();
    const created = await plans.savePlanAction(null, planForm());
    expect(created).toMatchObject({ ok: true });
    planId = created.ok ? created.data.id : "";
    expect(await planRow()).toMatchObject({ code, billingCycle: "yearly", priceMonthly: null, priceYearly: 2490_00, maxStaff: 3, maxVehiclesPerMonth: null, isPublic: false });
    expect(await planKeys()).toEqual([...ALWAYS_ON].sort());

    asAdmin();
    expect(await plans.savePlanAction(planId, planForm({ priceMonthly: "1" }))).toMatchObject({ ok: false, message: "Only a Super Admin can do that." });
    expect(await plans.savePlanAccessAction({ planId, modules: ["inventory"] })).toMatchObject({ ok: false });
    expect(await plans.saveAddonAction(null, { code: `a${stamp}`, name: "Extra Branch", unit: "branch", price: "999", isActive: true })).toMatchObject({ ok: false });
    expect((await planRow()).priceYearly).toBe(2490_00);

    auth.ctx = { user: { id: staffUserId, name: "Imran Khan", email: "x@example.test" }, platform: null };
    expect(await plans.savePlanAction(planId, planForm({ priceMonthly: "1" }))).toMatchObject({ ok: false });
  });

  it("offers a new add-on on every plan and lets each plan untick it", async () => {
    asSuper();
    const planAddons = async (id: string) => (await db.select({ a: schema.planAddon.addonId }).from(schema.planAddon).where(eq(schema.planAddon.planId, id))).map((r) => r.a);
    const created = await plans.saveAddonAction(null, { code: `a${stamp}`, name: "Extra Branch", unit: "branch", price: "999", isActive: true });
    expect(created).toMatchObject({ ok: true });
    addonId = created.ok ? created.data.id : "";
    expect(await planAddons(planId)).toContain(addonId);

    // Saving without the add-on list keeps it; an empty list unticks it, and the log says so.
    expect(await plans.savePlanAction(planId, planForm())).toMatchObject({ ok: true });
    expect(await planAddons(planId)).toContain(addonId);
    expect(await plans.savePlanAction(planId, planForm({ addonIds: [] }))).toMatchObject({ ok: true });
    expect(await planAddons(planId)).not.toContain(addonId);
    const [log] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "plan_addon"), eq(schema.activityLog.entityId, planId)));
    expect(log?.summary).toMatch(/removed .*Extra Branch/);
    expect((await planQueries.listPlans()).find((p) => p.id === planId)?.addonIds).toEqual([]);

    // A new plan starts with every active add-on.
    const other = await plans.savePlanAction(null, planForm({ code: `n${stamp}`, name: `New Plan ${stamp}` }));
    const otherId = other.ok ? other.data.id : "";
    try {
      expect(await planAddons(otherId)).toContain(addonId);
    } finally {
      await db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "plan"), eq(schema.activityLog.entityId, otherId)));
      await db.delete(schema.plan).where(eq(schema.plan.id, otherId));
    }

    expect(await plans.savePlanAction(planId, planForm({ addonIds: [addonId] }))).toMatchObject({ ok: true });
    expect(await planAddons(planId)).toEqual([addonId]);
  });

  it("rewrites plan_module on save and warns before taking a module away from garages", async () => {
    asSuper();
    expect(await plans.savePlanAccessAction({ planId, modules: ["inventory", "qc", "check_in"] })).toMatchObject({ ok: true });
    expect(await planKeys()).toEqual([...ALWAYS_ON, "check_in", "inventory", "qc"].sort());

    // A garage on the plan, using it.
    const [g] = await db.insert(schema.garage).values({ code: `PLN${stamp}`, name: "Kulkarni Auto Care", status: "active" }).returning();
    garageId = g!.id;
    const now = new Date();
    await db.insert(schema.garageSubscription).values({
      garageId,
      planId,
      cycle: "yearly",
      status: "active",
      price: 2490_00 * 12,
      currentPeriodStart: now,
      currentPeriodEnd: new Date(now.getTime() + 365 * 864e5),
    });

    const refused = await plans.savePlanAccessAction({ planId, modules: ["check_in", "qc"] });
    expect(refused).toMatchObject({ ok: false, fieldErrors: { impact: [expect.any(String)] } });
    expect(await planKeys()).toContain("inventory");
    expect(await plans.savePlanAccessAction({ planId, modules: ["check_in", "qc"], acknowledge: true })).toMatchObject({ ok: true });
    expect(await planKeys()).toEqual([...ALWAYS_ON, "check_in", "qc"].sort());
  });

  it("keeps the code once garages use the plan", async () => {
    asSuper();
    const r = await plans.savePlanAction(planId, planForm({ code: `x${stamp}`, priceYearly: "2590" }));
    expect(r).toMatchObject({ ok: false, fieldErrors: { code: [expect.any(String)] } });
    expect(await plans.savePlanAction(planId, planForm({ priceYearly: "2590" }))).toMatchObject({ ok: true });
    expect((await planRow()).priceYearly).toBe(2590_00);
  });

  it("asks for one cycle on a new plan, and before dropping one garages are on or waiting for", async () => {
    asSuper();
    const refused = { ok: false, fieldErrors: { billingCycle: [expect.any(String)] } };
    expect(await plans.savePlanAction(null, planForm({ code: `b${stamp}`, billingCycle: "" }))).toMatchObject(refused);
    // A garage is on this plan yearly.
    expect(await plans.savePlanAction(planId, planForm({ billingCycle: "monthly", priceMonthly: "2999" }))).toMatchObject({ ok: false, fieldErrors: { moveGarages: [expect.any(String)] } });
    expect(await plans.savePlanAction(planId, planForm({ billingCycle: "" }))).toMatchObject(refused);
    expect(await planRow()).toMatchObject({ billingCycle: "yearly", priceYearly: 2590_00 });

    // An older plan sells both until it's edited; a waiting monthly request keeps monthly on it.
    await db.update(schema.plan).set({ billingCycle: null, priceMonthly: 2999_00 }).where(eq(schema.plan.id, planId));
    expect(await plans.savePlanAction(planId, planForm({ billingCycle: "", priceMonthly: "2999", priceYearly: "2590" }))).toMatchObject({ ok: true });
    const [req] = await db
      .insert(schema.garageChangeRequest)
      .values({ garageId, entityType: "subscription", entityId: garageId, field: "plan", requestedValue: { planId, planName: "Test Plan", cycle: "monthly" } })
      .returning();
    expect(await plans.savePlanAction(planId, planForm({ priceYearly: "2590" }))).toMatchObject(refused);
    await db.delete(schema.garageChangeRequest).where(eq(schema.garageChangeRequest.id, req!.id));
    expect(await plans.savePlanAction(planId, planForm({ priceYearly: "2590" }))).toMatchObject({ ok: true });
    expect(await planRow()).toMatchObject({ billingCycle: "yearly", priceMonthly: null, priceYearly: 2590_00 });
  });

  it("moves the garages on a plan to its new billing cycle once confirmed", async () => {
    asSuper();
    const c = `m${stamp}`;
    const now = new Date();
    const end = new Date(now.getTime() + 10 * 864e5);
    const [p] = await db.insert(schema.plan).values({ code: c, name: `Older ${stamp}`, billingCycle: null, priceMonthly: 1000_00, priceYearly: 800_00, trialDays: 14 }).returning();
    const garages = await db
      .insert(schema.garage)
      .values(["trial", "active"].map((status, i) => ({ code: `M${i}-${stamp}`, name: `Move Garage ${i} ${stamp}`, status: status as "trial" | "active" })))
      .returning();
    const [onTrial, onYearly] = garages.map((g) => g.id) as [string, string];
    const rows = (id: string) => db.select().from(schema.garageSubscription).where(eq(schema.garageSubscription.garageId, id));
    const liveRow = async (id: string) => (await rows(id)).find((r) => r.status !== "expired")!;
    const save = (over: Record<string, unknown>) => plans.savePlanAction(p!.id, planForm({ code: c, name: `Older ${stamp}`, priceMonthly: "1000", priceYearly: "800", ...over }));
    try {
      await db.insert(schema.garageSubscription).values([
        { garageId: onTrial, planId: p!.id, cycle: "monthly", status: "trialing", price: 1000_00, trialEndsAt: end, currentPeriodStart: now, currentPeriodEnd: end },
        { garageId: onYearly, planId: p!.id, cycle: "yearly", status: "active", price: 9600_00, currentPeriodStart: now, currentPeriodEnd: end },
      ]);

      // Unconfirmed: names the one garage that moves and changes nothing.
      expect(await save({ billingCycle: "yearly" })).toMatchObject({ ok: false, fieldErrors: { moveGarages: [`Move Garage 0 ${stamp}`] } });
      expect(await rows(onTrial)).toHaveLength(1);

      // Monthly to yearly keeps the trial and its end; the garage already on yearly isn't touched.
      expect(await save({ billingCycle: "yearly", moveGarages: true })).toMatchObject({ ok: true, message: expect.stringContaining("1 garage moved") });
      expect(await liveRow(onTrial)).toMatchObject({ cycle: "yearly", status: "trialing", price: 9600_00, trialEndsAt: end, currentPeriodEnd: end });
      expect(await rows(onYearly)).toHaveLength(1);

      // A waiting request still refuses, confirmed or not.
      const [req] = await db
        .insert(schema.garageChangeRequest)
        .values({ garageId: onTrial, entityType: "subscription", entityId: onTrial, field: "plan", requestedValue: { planId: p!.id, planName: "Older", cycle: "yearly" } })
        .returning();
      expect(await save({ billingCycle: "infinite", moveGarages: true })).toMatchObject({ ok: false, fieldErrors: { billingCycle: [expect.any(String)] } });
      await db.delete(schema.garageChangeRequest).where(eq(schema.garageChangeRequest.id, req!.id));

      // Both older cycles dropped for infinite: free, no expiry, trial over.
      await db.update(schema.plan).set({ billingCycle: null }).where(eq(schema.plan.id, p!.id));
      expect(await save({ billingCycle: "infinite" })).toMatchObject({ ok: false, message: expect.stringContaining("monthly or yearly to infinite") });
      expect(await save({ billingCycle: "infinite", moveGarages: true })).toMatchObject({ ok: true, message: expect.stringContaining("2 garages moved") });
      for (const id of [onTrial, onYearly]) {
        const row = await liveRow(id);
        expect(row).toMatchObject({ cycle: "infinite", status: "active", price: 0, trialEndsAt: null });
        expect(neverEnds(row.currentPeriodEnd)).toBe(true);
      }
      expect((await db.select().from(schema.garage).where(eq(schema.garage.id, onTrial)))[0]!.status).toBe("active");

      // Back to a paid cycle: a period starts now.
      expect(await save({ billingCycle: "monthly", moveGarages: true })).toMatchObject({ ok: true });
      const paid = await liveRow(onYearly);
      expect(paid).toMatchObject({ cycle: "monthly", status: "active", price: 1000_00 });
      expect(neverEnds(paid.currentPeriodEnd)).toBe(false);
    } finally {
      await db.delete(schema.garage).where(inArray(schema.garage.id, [onTrial, onYearly]));
      await db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "plan"), eq(schema.activityLog.entityId, p!.id)));
      await db.delete(schema.plan).where(eq(schema.plan.id, p!.id));
    }
  });

  it("lists infinite plans last whatever their display order", async () => {
    asSuper();
    // planForm's plan has display order 50.
    const r = await plans.savePlanAction(null, planForm({ code: `i${stamp}`, name: `Internal ${stamp}`, billingCycle: "infinite", sortOrder: "0" }));
    const id = r.ok ? r.data.id : "";
    try {
      for (const list of [await planQueries.listPlans(), (await planQueries.planAccessData()).plans]) {
        const ids = list.map((p) => p.id);
        expect(ids.indexOf(id)).toBeGreaterThan(ids.indexOf(planId));
      }
    } finally {
      await db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "plan"), eq(schema.activityLog.entityId, id)));
      await db.delete(schema.plan).where(eq(schema.plan.id, id));
    }
  });

  it("reports MRR (yearly ÷ 12) and seats used against the plan's staff limit, Garage Admins not counted", async () => {
    const [adminRole, advisorRole] = await db
      .insert(schema.role)
      .values([
        { garageId, key: "garage_admin", name: "Garage Admin" },
        { garageId, key: "service_advisor", name: "Service Advisor" },
      ])
      .returning();
    await db.insert(schema.staff).values([
      { garageId, userId: adminId, roleId: adminRole!.id, employeeCode: "EMP-0000", name: "Owner" },
      { garageId, userId: staffUserId, roleId: advisorRole!.id, employeeCode: "EMP-0001", name: "Imran Khan" },
      { garageId, employeeCode: "EMP-0002", name: "Driver without login", isDriver: true },
    ]);
    const { rows, total } = await planQueries.listSubscriptions({ status: "live", cycle: undefined, planId }, undefined, 1, 25);
    expect(total).toBe(1);
    expect(rows[0]).toMatchObject({ garage: { id: garageId }, cycle: "yearly", status: "active", mrr: 2490_00, seatsUsed: 1, maxStaff: 3, lapsed: false });
  });

  it("turns modules on and off per garage, or for every garage, and resets them to the plan", async () => {
    asAdmin(); // Admins with the Garage Features area may override
    const enabled = async () => (await featureQueries.garageFeatures(garageId))!.enabled;
    const apply = features.applyModuleStateAction;
    expect(await enabled()).toContain("qc");
    expect(await enabled()).not.toContain("inventory");

    expect(await apply({ garageId, moduleKeys: ["inventory"], target: "on", reason: "" })).toMatchObject({ ok: false }); // reason required
    expect(await apply({ garageId, moduleKeys: ["inventory"], target: "on", reason: "Parts pilot agreed with owner" })).toMatchObject({ ok: true, data: { changes: 1 } });
    expect(await apply({ garageId, moduleKeys: ["qc"], target: "off", reason: "Owner does QC on paper" })).toMatchObject({ ok: true });
    expect(await enabled()).toContain("inventory");
    expect(await enabled()).not.toContain("qc");
    const state = await featureQueries.garageFeatures(garageId);
    expect(state!.rows.find((r) => r.key === "qc")).toMatchObject({ planDefault: true, effective: false, override: { enabled: false, reason: "Owner does QC on paper", updatedBy: "Arjun CarVolf" } });

    // Turning on what the plan already gives removes the override instead of adding one.
    expect(await apply({ garageId, moduleKeys: ["qc"], target: "on", reason: "Back on paper-free QC" })).toMatchObject({ ok: true, data: { changes: 1 } });
    expect((await featureQueries.garageFeatures(garageId))!.rows.find((r) => r.key === "qc")).toMatchObject({ effective: true, override: null });
    expect(await apply({ garageId, moduleKeys: ["qc"], target: "on", reason: "Again" })).toMatchObject({ ok: true, data: { changes: 0 } }); // nothing to do

    expect(await apply({ garageId, moduleKeys: ["settings"], target: "off", reason: "Always-on can't change" })).toMatchObject({ ok: false });

    // The matrix counts it for this garage.
    const matrix = await featureQueries.featureMatrix();
    const mine = matrix.garages.find((g) => g.id === garageId)!;
    expect(mine.on).toBe((await enabled()).filter((k) => featureQueries.TOGGLEABLE.includes(k)).length);
    expect(matrix.modules.inventory!.overridden).toBeGreaterThanOrEqual(1);

    // Reset to the plan; one activity entry per change.
    expect(await apply({ garageId, moduleKeys: ["inventory"], target: "plan" })).toMatchObject({ ok: true, data: { changes: 1 } });
    expect(await enabled()).not.toContain("inventory");
    const trail = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_module_override")));
    expect(trail).toHaveLength(4);

    // Every garage at once.
    expect(await apply({ garageId: null, moduleKeys: ["leads"], target: "on", reason: "Leads for everyone" })).toMatchObject({ ok: true });
    expect(await enabled()).toContain("leads");
    expect((await featureQueries.featureMatrix()).modules.leads!.on).toBe((await featureQueries.featureMatrix()).garages.length);
    expect(await apply({ garageId: null, moduleKeys: ["leads"], target: "plan" })).toMatchObject({ ok: true });
    expect(await enabled()).not.toContain("leads");

    auth.ctx = { user: { id: adminId, name: "Arjun CarVolf", email: "x@example.test" }, platform: { role: "admin", areas: ["plans"] } };
    expect(await apply({ garageId, moduleKeys: ["inventory"], target: "on", reason: "No area" })).toMatchObject({ ok: false });
    expect(await enabled()).not.toContain("inventory");
  });

  it("deletes unused plans, archives ones with past subscriptions, keeps ones in use", async () => {
    asSuper();
    // The test plan has a live garage: it stays.
    expect(await plans.deletePlanAction(planId)).toMatchObject({ ok: false, message: expect.stringMatching(/1 garage is on .* Move it to another plan first/) });
    asAdmin();
    const spare = await plans.savePlanAction(null, planForm({ code: `s${stamp}`, name: `Spare Plan ${stamp}` }));
    expect(spare.ok).toBe(false); // only a Super Admin creates plans
    asSuper();
    const created = await plans.savePlanAction(null, planForm({ code: `s${stamp}`, name: `Spare Plan ${stamp}` }));
    const spareId = created.ok ? created.data.id : "";
    asAdmin();
    expect(await plans.deletePlanAction(spareId)).toMatchObject({ ok: false }); // Admins can't delete
    asSuper();
    expect(await plans.deletePlanAction(spareId)).toMatchObject({ ok: true, message: "Plan deleted." });
    expect(await db.select().from(schema.plan).where(eq(schema.plan.id, spareId))).toHaveLength(0);

    // A plan garages were on before (no one now): deleted from lists, kept for their history.
    const old = await plans.savePlanAction(null, planForm({ code: `o${stamp}`, name: `Old Plan ${stamp}` }));
    oldPlanId = old.ok ? old.data.id : "";
    const now = new Date();
    await db.insert(schema.garageSubscription).values({
      garageId,
      planId: oldPlanId,
      cycle: "monthly",
      status: "expired",
      price: 999_00,
      currentPeriodStart: new Date(now.getTime() - 60 * 864e5),
      currentPeriodEnd: new Date(now.getTime() - 30 * 864e5),
    });
    expect(await plans.deletePlanAction(oldPlanId)).toMatchObject({ ok: true, message: expect.stringMatching(/past subscriptions still show it/) });
    const [kept] = await db.select().from(schema.plan).where(eq(schema.plan.id, oldPlanId));
    expect(kept).toMatchObject({ isActive: false, isPublic: false, name: `Old Plan ${stamp}` });
    expect(kept!.archivedAt).toBeInstanceOf(Date);
    expect(kept!.code).not.toBe(`o${stamp}`); // the code is free for a new plan
    expect((await planQueries.listPlans()).some((p) => p.id === oldPlanId)).toBe(false);
    expect(await db.select().from(schema.garageSubscription).where(eq(schema.garageSubscription.planId, oldPlanId))).toHaveLength(1);
    const again = await plans.savePlanAction(null, planForm({ code: `o${stamp}`, name: `Old Plan ${stamp}` }));
    expect(again.ok).toBe(true);
    if (again.ok) await db.delete(schema.plan).where(eq(schema.plan.id, again.data.id));
  });
});
