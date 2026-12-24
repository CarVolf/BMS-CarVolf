import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { INSPECTION_SECTIONS } from "@bms-carvolf/core/config/checklists";
import { checkInVehicle, returnWithoutRepair, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { approveEstimate, createEstimate, sendEstimate } from "@bms-carvolf/core/features/estimates/service";
import { completeInspection, InspectionError, saveInspectionDraft, startInspection } from "@bms-carvolf/core/features/inspections/service";
import { inspectionStats } from "@bms-carvolf/core/features/inspections/queries";
import { saveInspectionSchema, type InspectionItemInput } from "@bms-carvolf/core/features/inspections/schemas";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("check-in → inspection → job card (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `ins-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let swift = "";
  let city = "";
  let pads = "";
  let ctx: ServiceActor;
  const defaultCount = INSPECTION_SECTIONS.reduce((n, s) => n + s.items.length, 0);

  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
    return { onHand: toMilli(l.onHand) / 1000, reserved: toMilli(l.reserved) / 1000 };
  };
  const jobRow = async (id: string) => (await db.select().from(schema.job).where(eq(schema.job.id, id)))[0]!;
  const items = (inspectionId: string) =>
    db.select().from(schema.inspectionItem).where(eq(schema.inspectionItem.inspectionId, inspectionId)).orderBy(asc(schema.inspectionItem.sortOrder));
  const checkIn = (vehicleId: string, complaint = "Brake noise at low speed") =>
    db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId, source: "walk_in", complaint, odometerIn: 45210 }));
  /** The checklist as the page would send it, through the shared schema. */
  const parse = (rows: InspectionItemInput[]) => saveInspectionSchema.parse({ items: rows }).items;
  const asInput = (rows: Awaited<ReturnType<typeof items>>): InspectionItemInput[] =>
    rows.map((r) => ({ section: r.section, component: r.component, result: r.result, condition: r.condition as never, action: r.action as never, partId: r.partId, remarks: r.remarks ?? "" }));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Inspector", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `INT${stamp}`, name: "Inspection Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Priya Nair", phone: "+919829054321" }).returning();
    customerId = c!.id;
    const [v1, v2] = await db
      .insert(schema.vehicle)
      .values([
        { garageId, customerId, make: "Maruti", model: "Swift", registrationNo: "MH-12-AB-3456", registrationKey: "MH12AB3456", qrToken: `qa-${stamp}` },
        { garageId, customerId, make: "Honda", model: "City", registrationNo: "MH-02-CD-1122", registrationKey: "MH02CD1122", qrToken: `qb-${stamp}` },
      ])
      .returning();
    swift = v1!.id;
    city = v2!.id;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "BP-SW-1102", name: "Brake pads — front", sellingPrice: 1450_00, taxRate: 2800 }).returning();
    pads = p!.id;
    ctx = {
      user: { id: userId, name: "Inspector", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Inspector", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "5", reason: "opening" }));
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

  it("sends a checked-in job to inspection with the default checklist", async () => {
    const j = await checkIn(swift);
    const ins = await db.transaction((tx) => startInspection(tx, ctx, j.id, { type: "pre_service", priority: "medium" }));
    expect(ins.number).toMatch(/^INS-\d{4}$/);
    const rows = await items(ins.id);
    expect(rows).toHaveLength(defaultCount);
    expect(rows.every((r) => r.result === null)).toBe(true);
    expect((await jobRow(j.id)).stage).toBe("inspection");
    // A second inspection can't start while one is in progress.
    await expect(db.transaction((tx) => startInspection(tx, ctx, j.id, { type: "full", priority: "high" }))).rejects.toThrow(InspectionError);
  });

  it("completes the inspection: job card with tasks and reserved parts, job in service, then read-only", async () => {
    const [ins] = await db.select().from(schema.inspection).where(eq(schema.inspection.garageId, garageId));
    const rows = asInput(await items(ins!.id));
    const at = (component: string) => rows.findIndex((r) => r.component === component);

    // Saving a partial draft is fine; completing needs a result on every row.
    rows[at("Front Brake Pads")] = { ...rows[at("Front Brake Pads")]!, result: "attention", condition: "worn", action: "replace", partId: pads };
    const draft = await db.transaction((tx) => saveInspectionDraft(tx, ctx, ins!.id, parse(rows)));
    expect(draft).toMatchObject({ checked: 1, total: defaultCount });
    await expect(db.transaction((tx) => completeInspection(tx, ctx, ins!.id, parse(rows)))).rejects.toThrow(/no result/);

    const filled = rows.map((r) => (r.result ? r : { ...r, result: "ok" as const, condition: "good" as const, action: "no_action" as const }));
    filled[at("Rear Brake Pads / Shoes")] = { ...filled[at("Rear Brake Pads / Shoes")]!, result: "issue", condition: "damaged", action: "replace", partId: pads };
    filled[at("Engine Oil")] = { ...filled[at("Engine Oil")]!, result: "attention", condition: "low", action: "top_up" };
    filled[at("Wipers & Washers")] = { ...filled[at("Wipers & Washers")]!, result: "attention", condition: "worn", action: "monitor", remarks: "Blades streaking" };
    // A part on a non-Replace row is dropped, not put on the job card.
    filled[at("Battery")] = { ...filled[at("Battery")]!, result: "attention", condition: "corroded", action: "clean_treat", partId: pads };
    filled.push({ section: "custom", component: "Roof Rails", result: "issue", condition: "loose", action: "tighten", partId: null, remarks: "" });

    const done = await db.transaction((tx) => completeInspection(tx, ctx, ins!.id, parse(filled)));
    expect(done.workOrder).not.toBeNull();

    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, done.workOrder!.id));
    expect(wo).toMatchObject({ source: "inspection", sourceInspectionId: ins!.id, jobId: ins!.jobId });
    const tasks = await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, wo!.id)).orderBy(asc(schema.workOrderTask.sortOrder));
    expect(tasks.map((t) => t.title)).toEqual([
      "Brake noise at low speed",
      "Top Up · Engine Oil",
      "Clean / Treat · Battery",
      "Replace · Front Brake Pads",
      "Replace · Rear Brake Pads / Shoes",
      "Tighten · Roof Rails",
    ]);
    const saved = await items(ins!.id);
    const front = saved.find((r) => r.component === "Front Brake Pads")!;
    expect(tasks.find((t) => t.title === "Replace · Front Brake Pads")!.sourceInspectionItemId).toBe(front.id);
    expect(saved.find((r) => r.component === "Battery")!.partId).toBeNull();
    expect(saved).toHaveLength(defaultCount + 1);

    const lines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, wo!.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "part", partId: pads, unitPrice: 1450_00, taxRate: 2800, availability: "reserved" });
    expect(toMilli(lines[0]!.quantity)).toBe(2000);
    expect((await level(pads)).reserved).toBe(2);

    const [after] = await db.select().from(schema.inspection).where(eq(schema.inspection.id, ins!.id));
    expect(after!.status).toBe("completed");
    expect(after!.completedAt).not.toBeNull();
    // The Inspections page's cards: finished today counts in the month too; last year's in neither.
    expect(await inspectionStats(garageId, branchId)).toMatchObject({ completedToday: 1, completedThisMonth: 1 });
    await db.update(schema.inspection).set({ completedAt: new Date("2025-01-05T06:00:00Z") }).where(eq(schema.inspection.id, ins!.id));
    expect(await inspectionStats(garageId, branchId)).toMatchObject({ completedToday: 0, completedThisMonth: 0 });
    await db.update(schema.inspection).set({ completedAt: after!.completedAt }).where(eq(schema.inspection.id, ins!.id));
    expect((await jobRow(ins!.jobId)).stage).toBe("in_service");
    const events = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, ins!.jobId), eq(schema.jobEvent.type, "inspection_completed")));
    expect(events).toHaveLength(1);
    const log = await db
      .select()
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "inspection"), eq(schema.activityLog.entityId, ins!.id)));
    expect(log.map((l) => l.action).sort()).toEqual(["create", "status_change", "update"]);

    // Completed inspections are read-only.
    await expect(db.transaction((tx) => saveInspectionDraft(tx, ctx, ins!.id, parse(filled)))).rejects.toThrow(InspectionError);
    await expect(db.transaction((tx) => completeInspection(tx, ctx, ins!.id, parse(filled)))).rejects.toThrow(InspectionError);
  });

  it("holds the job card while the visit's estimate waits for the customer; approval opens it", async () => {
    for (const [i, send] of [false, true].entries()) {
      const [v] = await db
        .insert(schema.vehicle)
        .values({ garageId, customerId, make: "Tata", model: "Nexon", registrationNo: `MH-14-EF-770${i}`, registrationKey: `MH14EF770${i}`, qrToken: `qe-${stamp}-${i}` })
        .returning();
      const j = await checkIn(v!.id);
      const ins = await db.transaction((tx) => startInspection(tx, ctx, j.id, { type: "pre_service", priority: "medium" }));
      const quote = { discountMode: "amount" as const, discountValue: "", withGst: true, notes: null, lines: [{ kind: "labour" as const, garageServiceId: null, partId: null, description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800, minutes: 60 }] };
      const e = await db.transaction((tx) => createEstimate(tx, { ...ctx, staff: null } as never, j.id, quote, send));
      const rows = asInput(await items(ins.id)).map((r) => ({ ...r, result: "ok" as const, condition: "good" as const, action: "no_action" as const }));
      const worn = rows.findIndex((r) => r.component === "Front Brake Pads");
      const filled: InspectionItemInput[] = rows.map((r, n) => (n === worn ? { ...r, result: "issue", condition: "worn", action: "replace", partId: pads } : r));
      const before = await level(pads);

      const done = await db.transaction((tx) => completeInspection(tx, ctx, ins.id, parse(filled)));
      expect(done).toMatchObject({ workOrder: null, existingWorkOrder: null, awaitingEstimate: { id: e.id } });
      expect((await jobRow(j.id)).stage).toBe("estimate");
      expect(await level(pads)).toEqual(before);
      const cards = () => db.select().from(schema.workOrder).where(eq(schema.workOrder.jobId, j.id));
      expect(await cards()).toHaveLength(0);

      if (!send) await db.transaction((tx) => sendEstimate(tx, ctx, e.id));
      await db.transaction((tx) => approveEstimate(tx, ctx, e.id));
      expect(await cards()).toMatchObject([{ source: "estimate", sourceEstimateId: e.id }]);
      expect((await jobRow(j.id)).stage).toBe("in_service");
    }
  });

  it("RWR from check-in and from inspection; the return visit links back", async () => {
    const first = await checkIn(city, "AC not cooling");
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, first.id, { reason: "cost_too_high" }));
    expect((await jobRow(first.id)).stage).toBe("rwr");
    const [rwr] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, first.id));
    expect(rwr).toMatchObject({ stage: "check_in", reason: "cost_too_high" });

    const back = await checkIn(city, "AC not cooling, back for repair");
    expect(back.reopenedFrom).toBe(first.jobNumber);

    const ins = await db.transaction((tx) => startInspection(tx, ctx, back.id, { type: "diagnostics", priority: "low" }));
    await expect(db.transaction((tx) => returnWithoutRepair(tx, ctx, back.id, { reason: "other" }))).rejects.toThrow(/note/);
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, back.id, { reason: "other", note: "Customer will bring it after Diwali" }));
    const [second] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, back.id));
    expect(second).toMatchObject({ stage: "inspection", reason: "other" });
    // The visit is closed, so its draft checklist can't change any more.
    const rows = asInput(await items(ins.id));
    await expect(db.transaction((tx) => saveInspectionDraft(tx, ctx, ins.id, parse(rows)))).rejects.toThrow(InspectionError);
  });
});
