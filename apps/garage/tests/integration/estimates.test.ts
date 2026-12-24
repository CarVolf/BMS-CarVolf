import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { approveEstimate, createEstimate, EstimateError, rejectEstimate, sendEstimate, updateEstimate, type EstimateDraftInput } from "@bms-carvolf/core/features/estimates/service";
import { listEstimates } from "@bms-carvolf/core/features/estimates/queries";
import type { ListParams } from "@bms-carvolf/core/lib/list-params";
import type { GarageContext } from "@bms-carvolf/core/server/auth/session";
import type { EstimateLineDraft, EstimateView } from "@bms-carvolf/core/features/estimates/schemas";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("estimates (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `est-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let pads = "";
  let oil = "";
  let alignment = "";
  let ctx: ServiceActor;

  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
    return { onHand: toMilli(l.onHand) / 1000, reserved: toMilli(l.reserved) / 1000 };
  };
  const jobRow = async (id: string) => (await db.select().from(schema.job).where(eq(schema.job.id, id)))[0]!;
  const estimateRow = async (id: string) => (await db.select().from(schema.estimate).where(eq(schema.estimate.id, id)))[0]!;
  const estimateLines = (id: string) => db.select().from(schema.estimateLine).where(eq(schema.estimateLine.estimateId, id)).orderBy(asc(schema.estimateLine.sortOrder));
  const sheetFor = async (jobId: string) => (await db.select().from(schema.workOrder).where(eq(schema.workOrder.jobId, jobId)))[0];
  const sheetLines = (woId: string) => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId)).orderBy(asc(schema.workOrderLine.sortOrder));

  let vehicleSeq = 0;
  async function newJob() {
    vehicleSeq++;
    const reg = `MH12AB${String(3400 + vehicleSeq)}`;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `MH-12-AB-${3400 + vehicleSeq}`, registrationKey: reg, qrToken: `qr-${stamp}-${vehicleSeq}` })
      .returning();
    return db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }));
  }

  const lines = (padsQty: string, extra: EstimateLineDraft[] = []): EstimateLineDraft[] => [
    { kind: "service", garageServiceId: alignment, partId: null, description: "Wheel alignment", quantity: "1", unitPrice: 500_00, taxRate: 1800, minutes: 45 },
    { kind: "part", garageServiceId: null, partId: pads, description: "", quantity: padsQty, unitPrice: 1450_00, taxRate: 2800, minutes: null },
    { kind: "labour", garageServiceId: null, partId: null, description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800, minutes: 60 },
    ...extra,
  ];
  const draft = (l: EstimateLineDraft[], discountValue = ""): EstimateDraftInput => ({ lines: l, discountMode: "amount", discountValue, withGst: true, notes: null });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `EST${stamp}`, name: "Estimate Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [s] = await db.insert(schema.staff).values({ garageId, userId, employeeCode: "EMP-0001", name: "Advisor" }).returning();
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Priya Kulkarni", phone: "+919822012345" }).returning();
    customerId = c!.id;
    const [p1, p2] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "BP-1", name: "Brake pads — front", sellingPrice: 1450_00, taxRate: 2800, hsnCode: "87083000" },
        { garageId, partNumber: "EO-1", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, taxRate: 1800 },
      ])
      .returning();
    pads = p1!.id;
    oil = p2!.id;
    const [svc] = await db.insert(schema.garageService).values({ garageId, name: "Wheel alignment", sacCode: "998714", price: 500_00, minutes: 45 }).returning();
    alignment = svc!.id;
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: s!.id, name: "Advisor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "3", reason: "opening" }));
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "10", reason: "opening" }));
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  let jobId = "";
  let v1 = "";

  it("creates, sends and approves: job card opened, stock reserved, job in service", async () => {
    jobId = (await newJob()).id;
    const created = await db.transaction((tx) => createEstimate(tx, ctx, jobId, draft(lines("2"), "300")));
    v1 = created.id;
    expect(created.number).toEqual("EST-0001");
    expect(created.version).toBe(1);
    expect((await jobRow(jobId)).stage).toBe("estimate");

    const e = await estimateRow(v1);
    expect(e).toMatchObject({ status: "draft", isCurrent: true, subtotal: 4000_00, discount: 300_00 });
    const ls = await estimateLines(v1);
    expect(ls.map((l) => l.kind)).toEqual(["service", "part", "labour"]);
    expect(ls[1]!.description).toBe("Brake pads — front");
    expect(ls[1]!.hsnSac).toBe("87083000");
    expect(ls[0]!.hsnSac).toBe("998714");
    expect(ls.reduce((s, l) => s + l.discount, 0)).toBe(300_00);
    expect(e.total).toBe(Math.round(ls.reduce((s, l) => s + l.total, 0) / 100) * 100);

    // One current estimate per job.
    await expect(db.transaction((tx) => createEstimate(tx, ctx, jobId, draft(lines("1"))))).rejects.toThrow(EstimateError);
    // Can't decide on a draft.
    await expect(db.transaction((tx) => approveEstimate(tx, ctx, v1))).rejects.toThrow(EstimateError);

    // Drafts are edited in place.
    const edited = await db.transaction((tx) => updateEstimate(tx, ctx, v1, draft(lines("2"))));
    expect(edited).toMatchObject({ id: v1, version: 1, revised: false });
    expect((await estimateRow(v1)).discount).toBe(0);

    await db.transaction((tx) => sendEstimate(tx, ctx, v1));
    const sent = await estimateRow(v1);
    expect(sent.status).toBe("sent");
    const days = (sent.validUntil!.getTime() - sent.sentAt!.getTime()) / 864e5;
    expect(Math.round(days)).toBe(15);

    const r = await db.transaction((tx) => approveEstimate(tx, ctx, v1));
    expect(r.workOrder.created).toBe(true);
    expect((await estimateRow(v1)).status).toBe("approved");
    const wo = await sheetFor(jobId);
    expect(wo).toMatchObject({ source: "estimate", sourceEstimateId: v1 });
    const wl = await sheetLines(wo!.id);
    expect(wl.map((l) => l.description)).toEqual(["Wheel alignment", "Brake pads — front", "Brake service labour"]);
    expect(wl[1]).toMatchObject({ availability: "reserved", reservedQuantity: "2.000" });
    const tasks = await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, wo!.id)).orderBy(asc(schema.workOrderTask.sortOrder));
    // The visit's Service Request point, then the service; the labour line adds no task.
    expect(tasks.map((t) => [t.title, t.estimatedMinutes])).toEqual([
      ["Brake noise", null],
      ["Wheel alignment", 45],
    ]);
    expect((await level(pads)).reserved).toBe(2);
    expect((await jobRow(jobId)).stage).toBe("in_service");
  });

  let v2 = "";

  it("revises an approved estimate into v2 and syncs the job card on approval", async () => {
    const r = await db.transaction((tx) =>
      updateEstimate(
        tx,
        ctx,
        v1,
        draft(lines("3", [{ kind: "part", garageServiceId: null, partId: oil, description: "", quantity: "3.5", unitPrice: 520_00, taxRate: 1800, minutes: null }])),
      ),
    );
    v2 = r.id;
    expect(r).toMatchObject({ number: "EST-0001", version: 2, revised: true });
    expect(v2).not.toBe(v1);
    const old = await estimateRow(v1);
    expect(old).toMatchObject({ isCurrent: false, status: "approved" });
    expect(await estimateRow(v2)).toMatchObject({ isCurrent: true, status: "draft", number: "EST-0001", version: 2 });
    // Old versions are read-only.
    await expect(db.transaction((tx) => updateEstimate(tx, ctx, v1, draft(lines("1"))))).rejects.toThrow(EstimateError);

    await db.transaction((tx) => sendEstimate(tx, ctx, v2));
    const a = await db.transaction((tx) => approveEstimate(tx, ctx, v2));
    expect(a.workOrder.created).toBe(false);
    const wo = await sheetFor(jobId);
    const wl = await sheetLines(wo!.id);
    const padsLine = wl.find((l) => l.partId === pads)!;
    const oilLine = wl.find((l) => l.partId === oil)!;
    expect(padsLine).toMatchObject({ quantity: "3.000", reservedQuantity: "3.000", availability: "reserved" });
    expect(oilLine).toMatchObject({ reservedQuantity: "3.500", availability: "reserved" });
    expect((await level(pads)).reserved).toBe(3);
    expect((await level(oil)).reserved).toBe(3.5);
    expect((await jobRow(jobId)).stage).toBe("in_service");
    const sheets = await db.select().from(schema.workOrder).where(eq(schema.workOrder.jobId, jobId));
    expect(sheets).toHaveLength(1);
  });

  it("rejects mid-service without RWR: the visit continues on the job card", async () => {
    const r = await db.transaction((tx) => updateEstimate(tx, ctx, v2, draft(lines("4")), true));
    expect(r.version).toBe(3);
    const out = await db.transaction((tx) => rejectEstimate(tx, ctx, r.id, { reason: "cost_too_high" }));
    expect(out.rwr).toBe(false);
    expect(await estimateRow(r.id)).toMatchObject({ status: "rejected", rejectionReason: "cost_too_high" });
    expect((await jobRow(jobId)).stage).toBe("in_service");
    const cases = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, jobId));
    expect(cases).toHaveLength(0);
    // Reservations are untouched by the rejected revision.
    expect((await level(pads)).reserved).toBe(3);
  });

  it("rejects before service: the job is returned without repair", async () => {
    const j = await newJob();
    const e = await db.transaction((tx) => createEstimate(tx, ctx, j.id, draft(lines("1")), true));
    expect(e.number).toEqual("EST-0002");
    await expect(db.transaction((tx) => rejectEstimate(tx, ctx, e.id, { reason: "other" }))).rejects.toThrow(EstimateError);
    const out = await db.transaction((tx) => rejectEstimate(tx, ctx, e.id, { reason: "other", note: "Getting it done at the dealer" }));
    expect(out.rwr).toBe(true);
    expect((await jobRow(j.id)).stage).toBe("rwr");
    const [rwr] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, j.id));
    expect(rwr).toMatchObject({ stage: "estimate", reason: "other", reasonNote: "Getting it done at the dealer" });
    expect(await sheetFor(j.id)).toBeUndefined();
    // A closed visit's estimate can't be revised.
    await expect(db.transaction((tx) => updateEstimate(tx, ctx, e.id, draft(lines("1"))))).rejects.toThrow(EstimateError);
  });

  it("won't approve an expired estimate, and keeps out-of-stock parts pending on approval", async () => {
    const j = await newJob();
    const e = await db.transaction((tx) => createEstimate(tx, ctx, j.id, draft(lines("5")), true));
    await db
      .update(schema.estimate)
      .set({ validUntil: sql`now() - interval '1 day'` })
      .where(and(eq(schema.estimate.id, e.id), eq(schema.estimate.garageId, garageId)));
    await expect(db.transaction((tx) => approveEstimate(tx, ctx, e.id))).rejects.toThrow(/expired/);

    const v = await db.transaction((tx) => updateEstimate(tx, ctx, e.id, draft(lines("5")), true));
    expect(v.version).toBe(2);
    const a = await db.transaction((tx) => approveEstimate(tx, ctx, v.id));
    // 3 on hand, all reserved by the first job → nothing available; the line goes pending.
    expect(a.workOrder.pending).toBe(1);
    const wo = await sheetFor(j.id);
    expect(wo!.status).toBe("awaiting_parts");
  });

  it("lists an estimate under Open until it is approved, and again once revised", async () => {
    const scope = { ...ctx, branch: { id: branchId } } as unknown as GarageContext;
    const ids = async (status?: EstimateView) => (await listEstimates({ page: 1, size: 100, q: "" } as ListParams, { status }, scope)).rows.map((r) => r.id);
    const j = await newJob();
    const e = await db.transaction((tx) => createEstimate(tx, ctx, j.id, draft(lines("1"))));
    expect(await ids("open")).toContain(e.id);
    await db.transaction((tx) => sendEstimate(tx, ctx, e.id));
    expect(await ids("open")).toContain(e.id);

    await db.transaction((tx) => approveEstimate(tx, ctx, e.id));
    expect(await ids("open")).not.toContain(e.id);
    expect(await ids("approved")).toContain(e.id);
    expect(await ids("all")).toContain(e.id);
    expect(await ids()).toContain(e.id);

    const v2 = await db.transaction((tx) => updateEstimate(tx, ctx, e.id, draft(lines("2"))));
    expect(await ids("open")).toContain(v2.id);
    expect(await ids("approved")).not.toContain(e.id);
  });
});
