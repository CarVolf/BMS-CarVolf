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
const current = vi.hoisted(() => ({ id: "", branch: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: (k: string) => (k === "cv_branch" && current.branch ? { name: k, value: current.branch } : undefined), set: (_k: string, v: string) => void (current.branch = v) }) }));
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
  let mainId = "";
  let shopId = "";
  let otherBranchId = "";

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
    const branches = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "MAIN", name: "Main", isPrimary: true },
        { garageId, code: "SHOP", name: "Parts Shop" },
        { garageId: otherId, code: "MAIN", name: "Other Main", isPrimary: true },
      ])
      .returning({ id: schema.branch.id });
    [mainId, shopId, otherBranchId] = branches.map((b) => b.id) as [string, string, string];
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

  beforeEach(async () => {
    current.branch = "";
    await store([]);
    await db.delete(schema.branchProduct).where(eq(schema.branchProduct.garageId, garageId));
  });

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

  describe("per branch", () => {
    const narrow = async (keys: ("garage" | "inventory")[], branchId = shopId) => {
      const { setBranchLines } = await import("@bms-carvolf/core/features/branches/lines");
      const ctx = (await (await guards()).getContext())! as Parameters<typeof setBranchLines>[1];
      return db.transaction((tx) => setBranchLines(tx, ctx, branchId, keys));
    };
    const stored = async () => (await db.select().from(schema.branchProduct).where(eq(schema.branchProduct.garageId, garageId))).map((r) => [r.branchId, r.productKey]);

    it("changes the modules with the branch, and keeps the garage-wide set", async () => {
      await narrow(["inventory"]);
      const { getContext, assertCan, ForbiddenError } = await guards();
      const atMain = (await getContext())!;
      expect(atMain.branch!.id).toBe(mainId);
      expect(atMain.access!.modules).toContain("job_sheets");

      const { setActiveBranch } = await import("@bms-carvolf/core/server/actions/context");
      expect(await setActiveBranch(shopId)).toEqual({ ok: true, goHome: true });
      const atShop = (await getContext())!;
      expect(atShop.branch!.id).toBe(shopId);
      expect(atShop.access!.modules).not.toContain("job_sheets");
      expect(atShop.access!.modules).toContain("inventory");
      expect(atShop.garageModules).toEqual(atMain.access!.modules);
      await expect(assertCan("job_sheets", "create")).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("stores every line as no choice, logs the change, and refuses bad ones", async () => {
      expect(await narrow(["garage"])).toMatchObject({ changed: true });
      expect(await stored()).toEqual([[shopId, "garage"]]);
      expect(await narrow(["garage"])).toMatchObject({ changed: false });
      expect(await narrow(["garage", "inventory"])).toMatchObject({ changed: true });
      expect(await stored()).toEqual([]);
      await expect(narrow([])).rejects.toThrow(/at least one/);
      await expect(narrow(["garage"], otherBranchId)).rejects.toThrow(/no longer exists/);
      await store(["inventory"]);
      await expect(narrow(["garage"])).rejects.toThrow(/no longer has/);
      const log = await db.select({ s: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityId, shopId)));
      expect(log.map((l) => l.s)).toContain("Product lines at Parts Shop: Garage");
    });

    it("refuses the action while the gate is closed", async () => {
      const { saveBranchLines } = await import("@bms-carvolf/core/features/branches/actions");
      expect((await saveBranchLines(shopId, { products: ["inventory"] })).ok).toBe(false);
      await db.update(schema.role).set({ permissions: { branches: ["view", "edit", "settings"] } }).where(eq(schema.role.garageId, garageId));
      await db.insert(schema.planModule).values({ planId, moduleKey: "branches" });
      expect(await saveBranchLines(shopId, { products: ["inventory"] })).toMatchObject({ ok: false, message: expect.stringMatching(/can't be set per branch yet/) });
      expect(await stored()).toEqual([]);
      await db.update(schema.role).set({ permissions: Object.fromEntries(planModules.map((m) => [m, ["view", "create"]])) }).where(eq(schema.role.garageId, garageId));
    });

    it("stops new jobs and changes to old ones where the line is off, even from another branch", async () => {
      const { checkInVehicle, lockJob } = await import("@bms-carvolf/core/features/jobs/service");
      const { lockWorkOrder } = await import("@bms-carvolf/core/features/job-sheets/service");
      const [c] = await db.insert(schema.customer).values({ garageId, code: `CU-${stamp}`, name: "Asha Mehta", phone: "+919820125599" }).returning({ id: schema.customer.id });
      const [v] = await db
        .insert(schema.vehicle)
        .values({ garageId, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: "RJ-14-PL-0001", registrationKey: `RJ14PL${stamp}`, qrToken: `pl-${stamp}` })
        .returning({ id: schema.vehicle.id });
      const context = async () => (await (await guards()).getContext())! as Parameters<typeof checkInVehicle>[1] & { branches: { id: string }[] };
      const arrive = async (branchId: string) => {
        const ctx = await context();
        return db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId: c!.id, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 100, allowSecondOpenJob: true }));
      };
      const lock = async (id: string) => {
        const ctx = await context();
        return db.transaction((tx) => lockJob(tx, ctx, id));
      };
      const visit = await arrive(shopId);
      const [wo] = await db.insert(schema.workOrder).values({ garageId, jobId: visit.id, number: `JC-${stamp}` }).returning({ id: schema.workOrder.id });
      const ctxBefore = await context();
      await expect(db.transaction((tx) => lockWorkOrder(tx, ctxBefore, wo!.id))).resolves.toBeTruthy();

      await narrow(["inventory"]);
      // Still switched to Main, where job cards are on.
      const ctx = await context();
      await expect(lock(visit.id)).rejects.toThrow(/doesn't use the job's product line/);
      await expect(db.transaction((tx) => lockWorkOrder(tx, ctx, wo!.id))).rejects.toThrow(/doesn't use the job's product line/);
      await expect(arrive(shopId)).rejects.toThrow(/doesn't take jobs/);
      const atMain = await arrive(mainId);
      await expect(lock(atMain.id)).resolves.toBeTruthy();
      // The line is stored, and only one this branch takes can be chosen.
      expect((await lock(atMain.id)).productKey).toBe("garage");
      const choose = (productKey: "body_shop" | "inventory") =>
        db.transaction((tx) => checkInVehicle(tx, ctx, { branchId: mainId, productKey, customerId: c!.id, vehicleId: v!.id, source: "walk_in", complaint: "", odometerIn: 100, allowSecondOpenJob: true }));
      await expect(choose("body_shop")).rejects.toThrow(/doesn't take Body Shop jobs/);
      await expect(choose("inventory")).rejects.toThrow(/doesn't take Inventory Management jobs/);
      // A system job isn't limited.
      await expect(db.transaction((tx) => lockJob(tx, garageId, visit.id))).resolves.toBeTruthy();

      const { notify } = await import("@bms-carvolf/core/features/notifications/notify");
      const send = (branchId: string) => notify(db, { garage: { id: garageId } }, { event: "rwr", title: "branch test", module: "job_sheets", branchId });
      expect(await send(shopId)).toBe(0);
      expect(await send(mainId)).toBe(1);
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
    });

    it("filters job cards by line", async () => {
      const { listJobSheets } = await import("@bms-carvolf/core/features/job-sheets/queries");
      const ctx = (await (await guards()).getContext())! as NonNullable<Parameters<typeof listJobSheets>[2]>;
      const [c] = await db.insert(schema.customer).values({ garageId, code: `CF-${stamp}`, name: "Ravi", phone: "+919820125511" }).returning({ id: schema.customer.id });
      const [v] = await db
        .insert(schema.vehicle)
        .values({ garageId, customerId: c!.id, make: "Honda", model: "City", registrationNo: "RJ-14-PL-0002", registrationKey: `RJ14PF${stamp}`, qrToken: `pf-${stamp}` })
        .returning({ id: schema.vehicle.id });
      for (const [i, productKey] of ["garage", "body_shop"].entries()) {
        const [j] = await db.insert(schema.job).values({ garageId, branchId: mainId, customerId: c!.id, vehicleId: v!.id, jobNumber: `F${stamp}_${i}`, productKey }).returning({ id: schema.job.id });
        await db.insert(schema.workOrder).values({ garageId, jobId: j!.id, number: `JF-${i}-${stamp}` });
      }
      const list = async (product?: string) => {
        const r = await listJobSheets({ page: 1, size: 50, sort: undefined }, { tab: "all", product }, ctx);
        return { lines: r.rows.map((x) => x.productKey).sort(), total: r.total, tab: r.tabCounts.all };
      };
      expect(await list()).toEqual({ lines: ["body_shop", "garage"], total: 2, tab: 2 });
      expect(await list("body_shop")).toEqual({ lines: ["body_shop"], total: 1, tab: 1 });
      expect((await list("tyres")).total).toBe(2); // an unknown value filters nothing
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
    });

    it("adds up Inventory's Overview figures for the chosen branches only", async () => {
      const { inventoryFigures } = await import("@bms-carvolf/core/features/overview/queries");
      const none = await inventoryFigures({ garageId, branchIds: [mainId, shopId] }, true, db);
      expect(none).toEqual({ tracked: true, low: 0, value: 0, orders: 0 });
      const parts = await db
        .insert(schema.part)
        .values([
          { garageId, partNumber: "OK", name: "Enough", sellingPrice: 200_00, purchasePrice: 100_00, reorderLevel: "2", taxRate: 1800 },
          { garageId, partNumber: "LOW", name: "Low at the shop", sellingPrice: 100_00, purchasePrice: 50_00, reorderLevel: "5", taxRate: 1800, isAvailable: false },
        ])
        .returning({ id: schema.part.id });
      const level = (i: number, branchId: string, onHand: string) => ({ garageId, partId: parts[i]!.id, branchId, onHand });
      await db.insert(schema.stockLevel).values([level(0, mainId, "10"), level(0, shopId, "3"), level(1, mainId, "9"), level(1, shopId, "4")]);
      const [sup] = await db.insert(schema.supplier).values({ garageId, name: "Supplier" }).returning({ id: schema.supplier.id });
      await db.insert(schema.purchaseOrder).values(
        (["pending", "partially_received", "received", "draft"] as const).map((status, i) => ({ garageId, branchId: i ? shopId : mainId, supplierId: sup!.id, number: `PO-${i}-${stamp}`, status })),
      );
      expect(await inventoryFigures({ garageId, branchIds: [mainId] }, true, db)).toEqual({ tracked: true, low: 0, value: 1450_00, orders: 1 });
      expect(await inventoryFigures({ garageId, branchIds: [shopId] }, true, db)).toEqual({ tracked: true, low: 1, value: 500_00, orders: 1 });
      expect(await inventoryFigures({ garageId, branchIds: [mainId, shopId] }, true, db)).toEqual({ tracked: true, low: 1, value: 1950_00, orders: 2 });
      expect(await inventoryFigures({ garageId, branchIds: [mainId] }, false, db)).toEqual({ tracked: false, low: 1, value: null, orders: 1 });
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.part).where(eq(schema.part.garageId, garageId));
    });
  });
});
