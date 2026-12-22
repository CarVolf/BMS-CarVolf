import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import type { Db } from "@bms-carvolf/core/server/db";

/*
 * Stored product lines (garage_product) reach every place access is decided: the page and action
 * guards, notifications, Settings → Workflow and the console's Garage Features. Runs the real DAL
 * on the garage app's surface; only Next's request APIs and Better Auth's session read are faked.
 */
const current = vi.hoisted(() => ({ id: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined }));
vi.mock("@bms-carvolf/core/server/auth/auth", () => ({
  auth: { api: { getSession: async () => ({ user: { id: current.id, name: "Owner", email: `${current.id}@example.test` }, session: { id: `s-${current.id}` } }) } },
}));

const url = process.env.TEST_DATABASE_URL;
const originalSurface = process.env.APP_SURFACE;

describe.skipIf(!url)("product lines in access (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `lines-${stamp}`;
  const planCode = `lines-${stamp}`;
  const planModules: ModuleKey[] = ["job_sheets", "qc", "customers", "invoices", "inventory"];
  let garageId = "";
  let otherId = "";
  let planId = "";

  const store = async (keys: string[]) => {
    await db.delete(schema.garageProduct).where(eq(schema.garageProduct.garageId, garageId));
    if (keys.length) await db.insert(schema.garageProduct).values(keys.map((productKey) => ({ garageId, productKey })));
  };
  const guards = () => import("@bms-carvolf/core/server/auth/session");
  const modules = async () => (await (await guards()).getContext())!.access!.modules;

  beforeAll(async () => {
    process.env.APP_SURFACE = "garage";
    current.id = userId;
    await db.insert(schema.user).values({ id: userId, name: "Owner", email: `${userId}@example.test` });
    await db.insert(schema.session).values({ id: `s-${userId}`, token: `s-${userId}`, userId, app: "garage", expiresAt: new Date(Date.now() + 3_600_000) });
    const garages = await db
      .insert(schema.garage)
      .values([
        { code: `PL${stamp}`, name: "Lines Garage", status: "active" },
        { code: `PO${stamp}`, name: "Other Garage", status: "active" },
      ])
      .returning({ id: schema.garage.id });
    [garageId, otherId] = garages.map((g) => g.id) as [string, string];
    // Another garage's rows must never count for this one.
    await db.insert(schema.garageProduct).values({ garageId: otherId, productKey: "garage" });
    await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true });
    const [p] = await db.insert(schema.plan).values({ code: planCode, name: "Lines Plan", priceMonthly: 0, priceYearly: 0 }).returning({ id: schema.plan.id });
    planId = p!.id;
    await db.insert(schema.planModule).values(planModules.map((moduleKey) => ({ planId, moduleKey })));
    await db.insert(schema.garageSubscription).values({ garageId, planId, status: "active", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 864e5) });
    await db.insert(schema.garageSetting).values({ garageId, key: "workflow", value: { check_in: false, inspections: false, qc: true } });
    // Garage Features tries to force Job Cards on: a line that's off must still win.
    await db.insert(schema.garageModuleOverride).values({ garageId, moduleKey: "job_sheets", enabled: true });
    const [r] = await db
      .insert(schema.role)
      .values({ garageId, key: "garage_admin", name: "Garage Admin", permissions: Object.fromEntries(planModules.map((m) => [m, ["view", "create"]])) })
      .returning({ id: schema.role.id });
    await db.insert(schema.staff).values({ garageId, userId, roleId: r!.id, name: "Owner", employeeCode: "EMP-0001", status: "active" });
  });

  beforeEach(() => store([]));

  afterAll(async () => {
    for (const id of [garageId, otherId]) if (id) await db.delete(schema.garage).where(eq(schema.garage.id, id));
    if (planId) await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
    if (originalSurface === undefined) delete process.env.APP_SURFACE;
    else process.env.APP_SURFACE = originalSurface;
  });

  it("gives a garage with no rows the same modules as one with both default lines", async () => {
    const none = await modules();
    expect(none).toEqual(expect.arrayContaining(planModules));
    await store(["garage", "inventory"]);
    expect(await modules()).toEqual(none);
  });

  it("refuses the pages and actions of a line that is off, and keeps shared ones", async () => {
    await store(["inventory"]);
    const { requireModule, assertCan, ForbiddenError } = await guards();
    await expect(requireModule("job_sheets")).rejects.toMatchObject({ digest: expect.stringContaining("/no-access?module=job_sheets") });
    await expect(assertCan("job_sheets", "create")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assertCan("qc", "view")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assertCan("customers", "create")).resolves.toBeTruthy();
    await expect(requireModule("inventory")).resolves.toBeTruthy();
  });

  it("opens them again once the line is back", async () => {
    await store(["garage"]);
    const { assertCan, ForbiddenError } = await guards();
    await expect(assertCan("job_sheets", "create")).resolves.toBeTruthy();
    await expect(assertCan("inventory", "view")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("stops notifications for a line that is off", async () => {
    const { notify } = await import("@bms-carvolf/core/features/notifications/notify");
    const send = (module: ModuleKey) => notify(db, { garage: { id: garageId } }, { event: "rwr", title: `${module} test`, module });
    expect(await send("job_sheets")).toBe(1);
    await store(["inventory"]);
    expect(await send("job_sheets")).toBe(0);
    expect(await send("inventory")).toBe(1);
    const rows = await db.select({ title: schema.notification.title }).from(schema.notification).where(and(eq(schema.notification.garageId, garageId), eq(schema.notification.userId, userId)));
    expect(rows.map((r) => r.title).sort()).toEqual(["inventory test", "job_sheets test"]);
  });

  it("offers workflow steps only while a line that has them is on", async () => {
    const { workflowStepsInPlan } = await import("@bms-carvolf/core/features/settings/settings-store");
    expect(await workflowStepsInPlan(garageId, db)).toEqual(["qc"]);
    await store(["inventory"]);
    expect(await workflowStepsInPlan(garageId, db)).toEqual([]);
  });

  it("shows the real state in the console's Garage Features", async () => {
    const { featureMatrix, garageFeatures } = await import("@bms-carvolf/core/features/platform/features/queries");
    const onCount = async () => (await featureMatrix(db)).garages.find((g) => g.id === garageId)!.on;
    const before = await onCount();
    await store(["inventory"]);
    const row = (await garageFeatures(garageId, db))!.rows.find((r) => r.key === "job_sheets")!;
    expect(row).toMatchObject({ planDefault: true, effective: false });
    expect(await onCount()).toBe(before - 2); // Job Cards and Quality Control
  });
});
