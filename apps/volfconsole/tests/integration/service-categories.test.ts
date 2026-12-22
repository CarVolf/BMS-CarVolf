import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@/server/db";
import type { PlatformContext } from "@/server/auth/session";
import { provisionSchema, type ProvisionInput } from "@/features/platform/garages/schemas";
import type { LoginDirectory } from "@/features/platform/provision";

/*
 * Service categories in the console: unticked ones stay out of a new garage, Edit Categories on the
 * Services tab brings them back or switches them off, and the Service Master sync respects both.
 * Mirrors apps/garage/tests/integration/platform-garages.test.ts.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("service categories (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const adminId = `sc-admin-${stamp}`;
  const emailDomain = `sc${stamp}.example.test`;
  let ctx: PlatformContext;
  let stateId = "";
  let createdState = false;
  let planId = "";
  const categoryIds: string[] = [];
  const garageIds: string[] = [];
  let provision: typeof import("@/features/platform/provision");
  let service: typeof import("@/features/platform/garages/service");
  let sync: typeof import("@bms-carvolf/core/features/platform/masters/garage-sync");

  const directory: LoginDirectory = {
    async findByEmail(email) {
      const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
      return u ? { id: u.id, hasPassword: false } : null;
    },
    async create({ email, name }) {
      const id = `sc-${randomUUID()}`;
      await db.insert(schema.user).values({ id, email, name });
      return { id };
    },
    async remove(userId) {
      await db.delete(schema.user).where(eq(schema.user.id, userId));
    },
  };

  const input = (owner: string, plan: Partial<ProvisionInput["plan"]> = {}): ProvisionInput => ({
    basic: { name: "Balaji Auto Works", code: "", type: "independent", gstin: "", email: "workshop@example.test", phone: "9829012345", addressLine1: "MI Road", stateId, cityId: "", pincode: "" },
    team: { owner: { name: "Suresh Jain", email: `${owner}@${emailDomain}`, phone: "9829012345" }, members: [] },
    plan: { planId, cycle: "monthly", startTrial: false, serviceIds: [], ...plan },
    preferences: { requiresApproval: false },
  });
  const create = async (i: ProvisionInput) => {
    const r = await provision.createGarage(db, ctx, provisionSchema.parse(i), directory);
    if (r.ok) garageIds.push(r.result.garageId);
    return r;
  };
  const catalogueOf = async (garageId: string) =>
    (await db.select({ name: schema.garageService.name, active: schema.garageService.isActive }).from(schema.garageService).where(eq(schema.garageService.garageId, garageId)))
      .map((x) => `${x.name}:${x.active}`)
      .sort();

  beforeAll(async () => {
    provision = await import("@/features/platform/provision");
    service = await import("@/features/platform/garages/service");
    sync = await import("@bms-carvolf/core/features/platform/masters/garage-sync");
    await db.insert(schema.user).values({ id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` });
    ctx = {
      user: { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` },
      mustChangePassword: false,
      mustSetUpMfa: false,
      support: false,
      supportGrant: null,
      platform: { role: "super_admin", areas: ["garages"] },
      memberships: [],
      garage: null,
      staff: null,
      branches: [],
      branch: null,
      access: null,
      products: [],
      garageModules: [],
    };
    const [st] = await db.select({ id: schema.state.id }).from(schema.state).limit(1);
    createdState = !st;
    stateId = st?.id ?? (await db.insert(schema.state).values({ name: `SC State ${stamp}`, code: "ZX", gstCode: "95" }).returning())[0]!.id;
    const [p] = await db
      .insert(schema.plan)
      .values({ code: `sc-${stamp}`, name: "Test Categories", priceMonthly: 999_00, priceYearly: 830_00, maxBranches: 1, maxStaff: 3, maxVehiclesPerMonth: 100, trialDays: 0, isPublic: false })
      .returning();
    planId = p!.id;
    const cats = await db.insert(schema.serviceCategory).values([{ name: `SC Mechanical ${stamp}` }, { name: `SC Detailing ${stamp}` }]).returning();
    categoryIds.push(...cats.map((c) => c.id));
    const svc = await db
      .insert(schema.serviceMaster)
      .values([
        { categoryId: cats[0]!.id, name: "Clutch Overhaul", defaultPrice: 6500_00, defaultMinutes: 360 },
        { categoryId: cats[1]!.id, name: "Interior Deep Clean", defaultPrice: 1800_00, defaultMinutes: 180 },
      ])
      .returning();
    await db.insert(schema.planService).values(svc.map((x) => ({ planId, serviceId: x.id })));
  });

  afterAll(async () => {
    if (garageIds.length) await db.delete(schema.garage).where(inArray(schema.garage.id, garageIds));
    await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    if (categoryIds.length) {
      await db.delete(schema.serviceMaster).where(inArray(schema.serviceMaster.categoryId, categoryIds));
      await db.delete(schema.serviceCategory).where(inArray(schema.serviceCategory.id, categoryIds));
    }
    if (createdState && stateId) await db.delete(schema.state).where(eq(schema.state.id, stateId));
    await db.delete(schema.user).where(like(schema.user.email, `%@${emailDomain}`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, adminId));
    await db.delete(schema.user).where(eq(schema.user.id, adminId));
    await pool.end();
  });

  it("leaves unticked categories out of a new garage, refuses empty or unoffered picks, and gives everything by default", async () => {
    const [mech, detail] = categoryIds as [string, string];
    expect(await create(input("none", { categoryIds: [] }))).toMatchObject({ ok: false, fieldErrors: { "plan.categoryIds": [expect.stringMatching(/at least one/)] } });
    expect(await create(input("foreign", { categoryIds: [randomUUID()] }))).toMatchObject({ ok: false, fieldErrors: { "plan.categoryIds": [expect.stringMatching(/aren't offered/)] } });

    const r = await create(input("mech", { categoryIds: [mech] }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(await catalogueOf(r.result.garageId)).toEqual(["Clutch Overhaul:true"]);
    const excluded = await db.select({ c: schema.garageServiceCategoryExclusion.categoryId }).from(schema.garageServiceCategoryExclusion).where(eq(schema.garageServiceCategoryExclusion.garageId, r.result.garageId));
    expect(excluded).toEqual([{ c: detail }]);
    await db.transaction((tx) => sync.syncAllGarageCopies(tx as never));
    expect(await catalogueOf(r.result.garageId)).toEqual(["Clutch Overhaul:true"]);

    const all = await create(input("all"));
    if (!all.ok) throw new Error(JSON.stringify(all));
    expect(await catalogueOf(all.result.garageId)).toEqual(["Clutch Overhaul:true", "Interior Deep Clean:true"]);
  });

  it("Edit Categories re-ticks and unticks for an existing garage, logs each change and refuses no-ops", async () => {
    const [mech, detail] = categoryIds as [string, string];
    const r = await create(input("edit", { categoryIds: [mech] }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const garageId = r.result.garageId;
    const allIds = (await db.select({ id: schema.serviceCategory.id }).from(schema.serviceCategory)).map((c) => c.id);

    await db.transaction((tx) => service.setGarageServiceCategories(tx, ctx, garageId, allIds));
    expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:true", "Interior Deep Clean:true"]);
    await expect(db.transaction((tx) => service.setGarageServiceCategories(tx, ctx, garageId, allIds))).rejects.toThrow(/Nothing changed/);

    await db.transaction((tx) => service.setGarageServiceCategories(tx, ctx, garageId, allIds.filter((id) => id !== detail)));
    await db.transaction((tx) => sync.syncAllGarageCopies(tx as never));
    expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:true", "Interior Deep Clean:false"]);
    await expect(db.transaction((tx) => service.setGarageServiceCategories(tx, ctx, garageId, [randomUUID()]))).rejects.toThrow(/no longer exist/);

    const history = await db
      .select({ summary: schema.activityLog.summary })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), like(schema.activityLog.summary, "Service categories:%")));
    expect(history.map((h) => h.summary)).toEqual(expect.arrayContaining([expect.stringContaining("added SC Detailing"), expect.stringContaining("removed SC Detailing")]));
  });
});
