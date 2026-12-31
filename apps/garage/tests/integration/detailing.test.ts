import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { GarageServiceInput } from "@bms-carvolf/core/features/services/schemas";

/* Detailing Studio: the line on new jobs, services priced by car size, condition photos and the dashboard split. */
const url = process.env.TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  type C = { access: { modules: string[]; permissions: Record<string, string[]> } };
  const can = (module: string, right: string) => {
    const c = h.ctx as C;
    if (!c.access.modules.includes(module) || !c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
    return c;
  };
  return { ForbiddenError, assertCan: async (m: string, r: string) => can(m, r), requireModule: async (m: string) => can(m, "view") };
});
vi.mock("next/cache", () => ({ updateTag: () => {}, revalidateTag: () => {}, revalidatePath: () => {}, cacheTag: () => {}, cacheLife: () => {} }));

describe.skipIf(!url)("detailing studio (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `dtl-${stamp}`;
  const id = { g: "", b: "", c: "", v: "", make: "", model: "", staff: "", woD: "", woG: "", service: "" };
  let dir = "";
  let services: typeof import("@bms-carvolf/core/features/services/actions");
  let sheets: typeof import("@bms-carvolf/core/features/job-sheets/actions");
  let sheetQueries: typeof import("@bms-carvolf/core/features/job-sheets/queries");
  let overview: typeof import("@bms-carvolf/core/features/overview/queries");

  const wash = (over: Partial<GarageServiceInput> = {}): GarageServiceInput => ({ name: "Foam Wash", category: "Wash", sacCode: "9987", price: "499", minutes: "45", timeUnit: "min", taxRate: "1800", isActive: true, ...over });
  const signIn = (jobRights = ["view", "create", "edit"]) => {
    h.ctx = {
      user: { id: userId, name: "Neha Kulkarni", email: `${userId}@example.test` },
      garage: { id: id.g, name: "Gloss Detailing", code: `DT${stamp}`, status: "active" },
      staff: { id: id.staff, name: "Neha Kulkarni", roleKey: "garage_admin", roleName: "Garage Admin" },
      branch: { id: id.b },
      branches: [{ id: id.b }],
      support: false,
      access: { modules: ["settings", "job_sheets", "job_services", "estimates"], permissions: { settings: ["view", "settings"], job_sheets: jobRights, estimates: ["view", "create", "edit"] } },
    };
  };
  const sheet = async (productKey: "garage" | "detailing" | undefined) => {
    const r = await sheets.createServiceOrder({ vehicleId: id.v, odometerIn: "1200", source: "walk_in", productKey, allowSecondOpenJob: true, services: [], parts: [], charges: [], discountMode: "amount", discountValue: "", withGst: true, notes: "" });
    if (!r.ok || !("id" in r.data)) throw new Error(JSON.stringify(r));
    return r.data.id;
  };
  const lineOf = async (woId: string) => (await sheetQueries.getJobSheet(woId))!.productKey;
  const photo = async (phase: string, area = "") => {
    const form = new FormData();
    form.set("phase", phase);
    form.set("area", area);
    form.set("photo", new File([new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: "#1c70d4" } }).png().toBuffer())], "car.png", { type: "image/png" }));
    return form;
  };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dtl-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    services = await import("@bms-carvolf/core/features/services/actions");
    sheets = await import("@bms-carvolf/core/features/job-sheets/actions");
    sheetQueries = await import("@bms-carvolf/core/features/job-sheets/queries");
    overview = await import("@bms-carvolf/core/features/overview/queries");
    await db.insert(schema.user).values({ id: userId, name: "Neha Kulkarni", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `DT${stamp}`, name: "Gloss Detailing", status: "active" }).returning();
    id.g = g!.id;
    await db.insert(schema.garageProduct).values({ garageId: id.g, productKey: "detailing" });
    const [b] = await db.insert(schema.branch).values({ garageId: id.g, code: "MAIN", name: "Main" }).returning();
    id.b = b!.id;
    const [st] = await db.insert(schema.staff).values({ garageId: id.g, employeeCode: "EMP-1", name: "Neha Kulkarni" }).returning();
    id.staff = st!.id;
    const [c] = await db.insert(schema.customer).values({ garageId: id.g, code: "CU-0001", name: "Rahul Sharma", phone: "+919820125533" }).returning();
    id.c = c!.id;
    const [make] = await db.insert(schema.vehicleMake).values({ name: `ZZ Make ${stamp}` }).returning();
    id.make = make!.id;
    const [model] = await db.insert(schema.vehicleModel).values({ makeId: make!.id, name: "Trail", bodyType: "suv" }).returning();
    id.model = model!.id;
    const [v] = await db.insert(schema.vehicle).values({ garageId: id.g, customerId: id.c, make: make!.name, model: "Trail", registrationNo: "MH 12 DT 0001", registrationKey: "MH12DT0001", qrToken: `dtl-${stamp}` }).returning();
    id.v = v!.id;
    signIn();
  });

  afterAll(async () => {
    delete process.env.LOCAL_UPLOAD_DIR;
    await rm(dir, { recursive: true, force: true });
    await db.delete(schema.invoice).where(eq(schema.invoice.garageId, id.g));
    await db.delete(schema.job).where(eq(schema.job.garageId, id.g));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, id.g));
    await db.delete(schema.garage).where(eq(schema.garage.id, id.g));
    await db.delete(schema.vehicleModel).where(eq(schema.vehicleModel.id, id.model));
    await db.delete(schema.vehicleMake).where(eq(schema.vehicleMake.id, id.make));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("opens a job card for the chosen line, Garage when none is sent", async () => {
    id.woD = await sheet("detailing");
    id.woG = await sheet(undefined);
    expect([await lineOf(id.woD), await lineOf(id.woG)]).toEqual(["detailing", "garage"]);
    const list = (line?: string) => sheetQueries.listJobSheets({ page: 1, size: 20 } as never, { tab: "all", line }).then((r) => r.rows.map((x) => x.id));
    expect(await list("detailing")).toEqual([id.woD]);
    expect((await list()).length).toBe(2);
    expect((await list("nonsense")).length).toBe(2);
  });

  it("saves a price per size, keeps it when an older client leaves it out, and clears it when blank", async () => {
    const r = await services.saveGarageService(null, wash({ sizePrices: { hatchback: "", sedan: "599", suv: "799.50", luxury: "" } }));
    if (!r.ok) throw new Error(r.message);
    id.service = r.data.id;
    const stored = async () => (await db.select({ p: schema.garageService.sizePrices }).from(schema.garageService).where(eq(schema.garageService.id, id.service)))[0]!.p;
    expect(await stored()).toEqual({ sedan: 599_00, suv: 799_50 });
    await services.saveGarageService(id.service, wash({ price: "549" }));
    expect(await stored()).toEqual({ sedan: 599_00, suv: 799_50 });
    expect(await services.saveGarageService(id.service, wash({ sizePrices: { suv: "abc" } as never }))).toMatchObject({ ok: false, fieldErrors: { "sizePrices.suv": [expect.any(String)] } });
    await services.saveGarageService(id.service, wash({ sizePrices: { hatchback: "", sedan: "", suv: "", luxury: "" } }));
    expect(await stored()).toBeNull();
    await services.saveGarageService(id.service, wash({ sizePrices: { hatchback: "", sedan: "", suv: "799.50", luxury: "1299" } }));
  });

  it("prices services for the car: suggested from its model, then as set on the job card", async () => {
    const options = async () => {
      const o = await sheetQueries.jobSheetLineOptions(h.ctx as never, id.woD, "service");
      const { pricedBySize, ...size } = await sheetQueries.jobSheetCarSize(id.g, id.b, id.v);
      return { size, price: o!.services.find((x) => x.id === id.service)!.price, bySize: pricedBySize };
    };
    expect(await options()).toEqual({ size: { size: "suv", suggested: true }, price: 799_50, bySize: true });
    expect(await sheets.setCarSize(id.woD, "truck")).toMatchObject({ ok: false });
    expect(await sheets.setCarSize(id.woD, "luxury")).toMatchObject({ ok: true });
    expect(await options()).toEqual({ size: { size: "luxury", suggested: false }, price: 1299_00, bySize: true });
    await sheets.setCarSize(id.woD, "sedan");
    expect((await options()).price).toBe(499_00); // no sedan price: the service's own
  });

  it("opens a visit from Create Estimate for the chosen line, priced for the car", async () => {
    const estimates = await import("@bms-carvolf/core/features/estimates/actions");
    const o = await estimates.loadEstimateOptions(id.v);
    if (!o.ok) throw new Error(o.message);
    expect(o.data.services.find((x) => x.id === id.service)!.unitPrice).toBe(499_00); // a sedan, as just set
    const create = async (productKey?: "garage" | "detailing") => {
      const r = await estimates.createEstimateForVehicle({
        vehicleId: id.v, odometerIn: "1300", source: "walk_in", productKey, allowSecondOpenJob: true, intent: "draft",
        services: [{ custom: false, garageServiceId: id.service, description: "Foam Wash", minutes: "45", unitPrice: "499", taxRate: "1800" }], parts: [], charges: [], discountMode: "amount", discountValue: "", withGst: true, notes: "",
      });
      if (!r.ok || !("jobNumber" in r.data)) throw new Error(JSON.stringify(r));
      const [j] = await db.select({ line: schema.job.productKey }).from(schema.job).where(and(eq(schema.job.garageId, id.g), eq(schema.job.jobNumber, r.data.jobNumber)));
      return j!.line;
    };
    expect(await create("detailing")).toBe("detailing");
    expect(await create()).toBe("garage");
  });

  it("adds before and after photos, and keeps view-only people from changing them or the size", async () => {
    expect(await sheets.addConditionPhoto(id.woD, await photo("before", "Bonnet"))).toMatchObject({ ok: true });
    expect(await sheets.addConditionPhoto(id.woD, await photo("after"))).toMatchObject({ ok: true });
    expect(await sheets.addConditionPhoto(id.woD, await photo("during"))).toMatchObject({ ok: false });
    const none = await photo("before");
    none.delete("photo");
    expect(await sheets.addConditionPhoto(id.woD, none)).toMatchObject({ ok: false, message: "Choose a photo." });
    const points = (await sheetQueries.getJobSheet(id.woD))!.inspectionPoints;
    expect(points.map((p) => [p.phase, p.title])).toEqual([["before", "Before: Bonnet"], ["after", "After"]]);
    expect(points.every((p) => p.photoUrl?.startsWith(`/uploads/garages/${id.g}/inspection/`))).toBe(true);
    signIn(["view"]);
    expect(await sheets.addConditionPhoto(id.woD, await photo("before"))).toMatchObject({ ok: false });
    expect(await sheets.setCarSize(id.woD, "suv")).toMatchObject({ ok: false });
    signIn();
    expect(await sheets.removeInspectionPoint(id.woD, points[0]!.id)).toMatchObject({ ok: true });
    expect((await sheetQueries.getJobSheet(id.woD))!.inspectionPoints).toHaveLength(1);
  });

  it("splits the dashboard by line, with counter sales under Garage, and the two add up", async () => {
    const jobOf = async (wo: string) => (await db.select({ j: schema.workOrder.jobId }).from(schema.workOrder).where(eq(schema.workOrder.id, wo)))[0]!.j;
    const base = { garageId: id.g, branchId: id.b, customerId: id.c, customerName: "Rahul Sharma", status: "issued" as const, issuedAt: new Date("2026-11-14T06:00:00Z") };
    const invoices = await db
      .insert(schema.invoice)
      .values([
        { ...base, number: "I1", jobId: await jobOf(id.woD), total: 1000_00, amountPaid: 400_00 },
        { ...base, number: "I2", jobId: await jobOf(id.woG), total: 300_00 },
        { ...base, number: "I3", jobId: null, total: 50_00 },
      ])
      .returning();
    const [p] = await db.insert(schema.payment).values({ garageId: id.g, branchId: id.b, customerId: id.c, receiptNumber: "R1", method: "upi", amount: 400_00, receivedAt: base.issuedAt }).returning();
    await db.insert(schema.paymentAllocation).values({ paymentId: p!.id, invoiceId: invoices[0]!.id, amount: 400_00 });
    const read = async (product?: "garage" | "detailing") => {
      const s = { garageId: id.g, branchIds: [id.b], product };
      const [x, series, queue] = await Promise.all([
        overview.headline(s, { from: "2026-11-01", to: "2026-12-01" }, "2026-11-14", db as never),
        overview.revenueSeries(s, "2026-11-14", db as never),
        overview.pendingQueue(s, "2026-11-14", db as never),
      ]);
      return { revenue: x.revenue.value, active: x.activeJobs.value, due: x.pending.value, collected: series.at(-1)!.collected, queue: queue.map((r) => r.number).sort() };
    };
    expect(await read("detailing")).toEqual({ revenue: 1000_00, active: 1, due: 600_00, collected: 400_00, queue: ["I1"] });
    expect(await read("garage")).toEqual({ revenue: 350_00, active: 1, due: 350_00, collected: 0, queue: ["I2", "I3"] });
    expect(await read()).toEqual({ revenue: 1350_00, active: 2, due: 950_00, collected: 400_00, queue: ["I1", "I2", "I3"] });
    await db.delete(schema.payment).where(eq(schema.payment.id, p!.id));
  });

  it("turning the line on turns Services on, and records keep it from being turned off", async () => {
    const { setBusinessProduct } = await import("@bms-carvolf/core/features/products/service");
    const actor = { user: { id: userId, name: "Neha", email: "" }, platform: { role: "super_admin", areas: ["features"] } } as never;
    const set = (enabled: boolean) => db.transaction((tx) => setBusinessProduct(tx as never, actor, { garageId: id.g, product: "detailing", enabled, reason: "Detailing pilot" }));
    await expect(set(false)).rejects.toThrow("Cannot turn off Detailing Studio while it has records");
    await db.update(schema.garageProduct).set({ enabled: false }).where(and(eq(schema.garageProduct.garageId, id.g), eq(schema.garageProduct.productKey, "detailing")));
    await set(true);
    const [o] = await db.select().from(schema.garageModuleOverride).where(and(eq(schema.garageModuleOverride.garageId, id.g), eq(schema.garageModuleOverride.moduleKey, "job_services")));
    expect(o!.enabled).toBe(true);
  });
});
