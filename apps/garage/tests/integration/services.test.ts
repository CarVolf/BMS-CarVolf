import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { GarageServiceInput } from "@bms-carvolf/core/features/services/schemas";

/*
 * Services belong to the garage: who may change them, what deleting does, that CarVolf's old copies
 * are never offered again, and that only a Super Admin turns Services on or off.
 */
const url = process.env.TEST_DATABASE_URL;

type Ctx = { support?: boolean; platform?: { role: string; areas: string[] } | null; access: { modules: string[]; permissions: Record<string, string[]> }; garage: { id: string } | null };
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const can = (module: string, right: string) => {
    const c = h.ctx as Ctx;
    if (!c.access.modules.includes(module) || !c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => can(module, right),
    requireModule: async (module: string) => can(module, "view"),
    requirePlatform: async () => h.ctx,
    assertPlatform: async (area: string) => {
      const c = h.ctx as Ctx;
      if (!c.platform?.areas.includes(area)) throw new ForbiddenError("You don't have permission to do that.");
      return c;
    },
  };
});
vi.mock("next/cache", () => ({ updateTag: () => {}, revalidateTag: () => {}, revalidatePath: () => {}, cacheTag: () => {}, cacheLife: () => {} }));

describe.skipIf(!url)("garage services (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `svc-${stamp}`;
  const ids = { a: "", b: "", branch: "", customer: "", vehicle: "", master: "", category: "", copy: "", other: "" };
  let actions: typeof import("@bms-carvolf/core/features/services/actions");
  let queries: typeof import("@bms-carvolf/core/features/services/queries");

  const input = (over: Partial<GarageServiceInput> = {}): GarageServiceInput => ({ name: "Wheel Alignment", category: "Mechanical", sacCode: "9987", price: "799", minutes: "45", timeUnit: "min", taxRate: "1800", isActive: true, ...over });
  const signIn = (over: { rights?: string[]; modules?: string[]; support?: boolean; garageId?: string } = {}) => {
    h.ctx = {
      user: { id: userId, name: "Mahesh Sharma", email: `${userId}@example.test` },
      garage: { id: over.garageId ?? ids.a, name: "Shree Ganesh Motors", code: "SVC", status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000003", name: "Mahesh Sharma", roleKey: "garage_admin", roleName: "Garage Admin" },
      branch: { id: ids.branch },
      branches: [{ id: ids.branch }],
      support: over.support ?? false,
      access: { modules: over.modules ?? ["settings", "job_sheets", "job_services"], permissions: { settings: over.rights ?? ["view", "settings"], job_sheets: ["view", "create", "edit"] } },
    };
  };
  const row = async (id: string) => (await db.select().from(schema.garageService).where(eq(schema.garageService.id, id)))[0];
  const add = async (over: Partial<GarageServiceInput>) => {
    const r = await actions.saveGarageService(null, input(over));
    if (!r.ok) throw new Error(r.message);
    return r.data.id;
  };

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/services/actions");
    queries = await import("@bms-carvolf/core/features/services/queries");
    await db.insert(schema.user).values({ id: userId, name: "Mahesh Sharma", email: `${userId}@example.test` });
    const [a, b] = await db
      .insert(schema.garage)
      .values([
        { code: `SVA${stamp}`, name: "Shree Ganesh Motors", status: "active" },
        { code: `SVB${stamp}`, name: "Balaji Auto Works", status: "active" },
      ])
      .returning();
    ids.a = a!.id;
    ids.b = b!.id;
    const [br] = await db.insert(schema.branch).values({ garageId: ids.a, code: "MAIN", name: "Main" }).returning();
    ids.branch = br!.id;
    const [c] = await db.insert(schema.customer).values({ garageId: ids.a, code: "CU-0001", name: "Rahul Sharma", phone: "+919820125533" }).returning();
    ids.customer = c!.id;
    // What CarVolf gave garages before: a copy of a master service. And another garage's own service.
    const [cat] = await db.insert(schema.serviceCategory).values({ name: `ZZ Svc ${stamp}` }).returning();
    ids.category = cat!.id;
    const [m] = await db.insert(schema.serviceMaster).values({ categoryId: cat!.id, name: "Oil Change", defaultPrice: 499_00, defaultMinutes: 60 }).returning();
    ids.master = m!.id;
    const [copy, other] = await db
      .insert(schema.garageService)
      .values([
        { garageId: ids.a, serviceMasterId: m!.id, name: "Oil Change", category: "Mechanical", price: 499_00, minutes: 60 },
        { garageId: ids.b, serviceMasterId: null, name: "Interior Cleaning", category: "Detailing", price: 900_00, minutes: 90 },
      ])
      .returning();
    ids.copy = copy!.id;
    ids.other = other!.id;
  });
  beforeEach(() => signIn());

  afterAll(async () => {
    await db.delete(schema.activityLog).where(inArray(schema.activityLog.garageId, [ids.a, ids.b]));
    await db.delete(schema.garage).where(inArray(schema.garage.id, [ids.a, ids.b]));
    await db.delete(schema.serviceMaster).where(eq(schema.serviceMaster.id, ids.master));
    await db.delete(schema.serviceCategory).where(eq(schema.serviceCategory.id, ids.category));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  const everyWrite = () => [
    actions.saveGarageService(null, input({ name: "Refused" })),
    actions.saveGarageService(ids.other, input({ name: "Refused" })),
    actions.setGarageServiceActive(ids.other, false),
    actions.deleteGarageService(ids.other),
    actions.renameServiceCategory({ from: "Detailing", to: "Refused" }),
    actions.deleteServiceCategory("Detailing"),
  ];

  it.each([
    ["a role that only views Settings", { rights: ["view", "create", "edit"] }, /access/],
    ["CarVolf in support mode", { support: true }, /Only the garage/],
    ["a garage with Services off", { modules: ["settings", "job_sheets"] }, /aren't turned on/],
  ])("refuses every change by %s", async (_, who, message) => {
    signIn(who);
    for (const r of await Promise.all(everyWrite())) expect(r).toMatchObject({ ok: false, message: expect.stringMatching(message) });
  });

  it("keeps one garage out of another's services", async () => {
    for (const r of (await Promise.all(everyWrite())).slice(1)) expect(r.ok).toBe(false);
    await actions.deleteGarageService((await db.select().from(schema.garageService).where(eq(schema.garageService.name, "Refused")))[0]!.id);
    expect(await row(ids.other)).toMatchObject({ name: "Interior Cleaning", category: "Detailing", isActive: true, deletedAt: null });
  });

  it("starts empty: CarVolf's old copies are neither listed, offered nor editable", async () => {
    expect(await queries.listOwnServices()).toEqual([]);
    const { cachedServiceCatalogue } = await import("@bms-carvolf/core/server/reference-cache");
    // Still readable, so an open estimate that uses it shows its name; never offered.
    expect(await cachedServiceCatalogue(ids.a, ids.branch)).toMatchObject([{ id: ids.copy, name: "Oil Change", isActive: false }]);
    expect((await actions.setGarageServiceActive(ids.copy, true)).ok).toBe(false);
    expect((await actions.deleteGarageService(ids.copy)).ok).toBe(false);
    // Its name is free for the garage's own service.
    const own = await add({ name: "Oil Change", price: "1,499.50" });
    expect(await row(own)).toMatchObject({ price: 149950, serviceMasterId: null, category: "Mechanical", taxRate: 1800, isActive: true });
    expect((await queries.listOwnServices()).map((s) => s.id)).toEqual([own]);
    expect(await row(ids.copy)).toMatchObject({ name: "Oil Change", price: 499_00, isActive: true, deletedAt: null });
  });

  it("adds, edits and switches a service, with unique names and one entry in the activity log each", async () => {
    const id = await add({ name: "Brake Service", category: "mechanical" });
    expect((await row(id))!.category).toBe("Mechanical"); // the category already in use, not a second one
    expect(await actions.saveGarageService(null, input({ name: "BRAKE service" }))).toMatchObject({ ok: false, fieldErrors: { name: [expect.stringMatching(/already have/)] } });
    expect(await actions.saveGarageService(id, input({ name: "Brake Service", price: "2100", minutes: "2", timeUnit: "hr" }))).toMatchObject({ ok: true });
    expect(await row(id)).toMatchObject({ price: 210_000, minutes: 120 });
    expect(await actions.setGarageServiceActive(id, false)).toMatchObject({ ok: true });
    expect((await row(id))!.isActive).toBe(false);
    const log = await db.select({ summary: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.garageId, ids.a), eq(schema.activityLog.entityId, id))).orderBy(schema.activityLog.createdAt);
    expect(log.map((l) => l.summary)).toEqual([expect.stringContaining("Added service Brake Service"), expect.stringContaining("Updated service Brake Service"), "Turned off service Brake Service"]);
  });

  it("deletes an unused service, and archives one an invoice uses so the invoice keeps it", async () => {
    const unused = await add({ name: "AC Gas Refill" });
    expect(await actions.deleteGarageService(unused)).toMatchObject({ ok: true, data: { archived: false } });
    expect(await row(unused)).toBeUndefined();

    const used = await add({ name: "Clutch Overhaul" });
    const [inv] = await db.insert(schema.invoice).values({ garageId: ids.a, branchId: ids.branch, customerId: ids.customer, customerName: "Rahul Sharma" }).returning();
    const [line] = await db.insert(schema.invoiceLine).values({ invoiceId: inv!.id, kind: "service", garageServiceId: used, description: "Clutch Overhaul", unitPrice: 6500_00, taxableAmount: 6500_00, total: 7670_00 }).returning();
    expect(await actions.deleteGarageService(used)).toMatchObject({ ok: true, data: { archived: true } });
    expect((await row(used))!.deletedAt).not.toBeNull();
    expect((await db.select().from(schema.invoiceLine).where(eq(schema.invoiceLine.id, line!.id)))[0]).toMatchObject({ garageServiceId: used, description: "Clutch Overhaul", unitPrice: 6500_00 });
    expect((await queries.listOwnServices()).some((s) => s.id === used)).toBe(false);
    const { cachedServiceCatalogue } = await import("@bms-carvolf/core/server/reference-cache");
    expect((await cachedServiceCatalogue(ids.a, ids.branch)).find((s) => s.id === used)).toMatchObject({ isActive: false });
    // Gone for the garage: no second delete, and the name can be used again.
    expect((await actions.deleteGarageService(used)).ok).toBe(false);
    expect((await actions.saveGarageService(null, input({ name: "Clutch Overhaul" }))).ok).toBe(true);
  });

  it("keeps the parts that go with a service, and offers them when it is picked", async () => {
    const [oil, filter] = await db
      .insert(schema.part)
      .values([
        { garageId: ids.a, partNumber: "EO-1", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 500_00 },
        { garageId: ids.a, partNumber: "OF-1", name: "Oil Filter", sellingPrice: 250_00 },
      ])
      .returning();
    const [foreign] = await db.insert(schema.part).values({ garageId: ids.b, partNumber: "BX-1", name: "Another Garage's Part", sellingPrice: 100_00 }).returning();
    const id = await add({ name: "Full Service", parts: [{ partId: oil!.id, quantity: "3.5" }, { partId: filter!.id, quantity: "1" }] });
    const { resolveServiceParts } = await import("@bms-carvolf/core/features/service-parts/resolve");
    const offered = async () => (await resolveServiceParts(db, ids.a, ids.branch, [id])).get(id)!.parts.map((p) => [p.name, p.quantity, p.unitPrice]);
    expect(await offered()).toEqual([["Engine Oil 5W-30", "3.500", 500_00], ["Oil Filter", "1.000", 250_00]]);
    expect((await queries.listOwnServices()).find((s) => s.id === id)!.parts).toHaveLength(2);

    // Left out of the input, they stay; another garage's part and a repeated one are refused, changing nothing.
    expect((await actions.saveGarageService(id, input({ name: "Full Service", price: "2999" }))).ok).toBe(true);
    expect(await actions.saveGarageService(id, input({ name: "Renamed", parts: [{ partId: oil!.id, quantity: "1" }, { partId: foreign!.id, quantity: "1" }] }))).toMatchObject({ ok: false, fieldErrors: { "parts.1.partId": [expect.stringMatching(/inventory/)] } });
    expect((await actions.saveGarageService(id, input({ name: "Renamed", parts: [{ partId: oil!.id, quantity: "1" }, { partId: oil!.id, quantity: "2" }] }))).ok).toBe(false);
    expect((await row(id))!.name).toBe("Full Service");
    expect(await offered()).toHaveLength(2);

    expect((await actions.saveGarageService(id, input({ name: "Full Service", price: "2999", parts: [{ partId: filter!.id, quantity: "2" }] }))).ok).toBe(true);
    expect(await offered()).toEqual([["Oil Filter", "2.000", 250_00]]);
    expect((await actions.saveGarageService(id, input({ name: "Full Service", price: "2999", parts: [] }))).ok).toBe(true);
    expect(await offered()).toEqual([]);
  });

  it("renames a category on all its services and moves them to Other Services when it is deleted", async () => {
    const one = await add({ name: "Foam Wash", category: "Washing" });
    const two = await add({ name: "Underbody Wash", category: "Washing" });
    expect(await actions.renameServiceCategory({ from: "Washing", to: "mechanical" })).toMatchObject({ ok: false, fieldErrors: { to: [expect.any(String)] } });
    expect((await actions.renameServiceCategory({ from: "Washing", to: "Car Care" })).ok).toBe(true);
    expect([(await row(one))!.category, (await row(two))!.category]).toEqual(["Car Care", "Car Care"]);
    expect((await actions.deleteServiceCategory("Car Care")).ok).toBe(true);
    expect([(await row(one))!.category, (await row(two))!.category]).toEqual([null, null]);
    expect((await actions.deleteServiceCategory("Car Care")).ok).toBe(false);
  });

  it("puts only the garage's own active services on a job card", async () => {
    const { addLine } = await import("@bms-carvolf/core/features/job-sheets/actions");
    const off = await add({ name: "Headlight Polish", isActive: false });
    const [v] = await db.insert(schema.vehicle).values({ garageId: ids.a, customerId: ids.customer, make: "Honda", model: "City", registrationNo: "MH-02-AB-1122", registrationKey: "MH02AB1122", qrToken: `qr-svc-${stamp}` }).returning();
    const [job] = await db.insert(schema.job).values({ garageId: ids.a, branchId: ids.branch, vehicleId: v!.id, customerId: ids.customer, jobNumber: `SV-${stamp}`, stage: "in_service" }).returning();
    const [wo] = await db.insert(schema.workOrder).values({ garageId: ids.a, jobId: job!.id, number: `SVW-${stamp}`, status: "in_progress" }).returning();
    const line = (garageServiceId: string) => addLine(wo!.id, { kind: "service", garageServiceId, quantity: "1", unitPrice: "499", discount: "" });
    for (const id of [ids.copy, off, ids.other]) expect(await line(id)).toMatchObject({ ok: false, message: expect.stringMatching(/isn't in the catalogue/) });
    expect(await line(await add({ name: "Battery Check" }))).toMatchObject({ ok: true });
  });

  it("only a Super Admin turns Services on or off; other admins still switch pages", async () => {
    const { applyModuleStateAction } = await import("@bms-carvolf/core/features/platform/features/actions");
    const admin = (role: string) => (h.ctx = { user: { id: userId, name: "CarVolf Admin", email: `${userId}@example.test` }, platform: { role, areas: ["features"] }, garage: null, staff: null });
    const set = (moduleKeys: string[], target: "on" | "off" | "plan") => applyModuleStateAction({ garageId: ids.a, moduleKeys, target, reason: "Agreed with the owner" });
    const state = async () => (await db.select({ on: schema.garageModuleOverride.enabled }).from(schema.garageModuleOverride).where(and(eq(schema.garageModuleOverride.garageId, ids.a), eq(schema.garageModuleOverride.moduleKey, "job_services"))))[0]?.on;

    admin("admin");
    for (const target of ["on", "off", "plan"] as const) expect(await set(["reports", "job_services"], target)).toMatchObject({ ok: false, message: expect.stringMatching(/Only a Super Admin/) });
    expect(await state()).toBeUndefined();
    expect((await set(["reports"], "on")).ok).toBe(true);

    admin("super_admin");
    expect((await set(["job_services"], "on")).ok).toBe(true);
    expect(await state()).toBe(true);
    const [log] = await db.select({ summary: schema.activityLog.summary }).from(schema.activityLog).where(and(eq(schema.activityLog.garageId, ids.a), eq(schema.activityLog.entityType, "garage_module_override"))).orderBy(desc(schema.activityLog.createdAt)).limit(1);
    expect(log!.summary).toMatch(/turned on Services/);
    // Off hides the screen but keeps what the garage set up.
    const before = await db.$count(schema.garageService, eq(schema.garageService.garageId, ids.a));
    expect((await set(["job_services"], "off")).ok).toBe(true);
    expect(await db.$count(schema.garageService, eq(schema.garageService.garageId, ids.a))).toBe(before);
  });
});
