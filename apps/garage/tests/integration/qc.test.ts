import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock } from "@bms-carvolf/core/server/inventory/stock";
import { documentTotals } from "@bms-carvolf/core/lib/money";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import { QC_SECTIONS } from "@bms-carvolf/core/config/checklists";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { completeWork, setTaskStatus, startWorkOrder } from "@bms-carvolf/core/features/job-sheets/workflow";
import { createDraftInvoiceFromWorkOrder, placeOfSupply } from "@bms-carvolf/core/features/invoices/service";
import { QcError, qcScore, submitQcCheck, type QcItemInput } from "@bms-carvolf/core/features/qc/service";

const url = process.env.TEST_DATABASE_URL;

const allItems = (failed: string[] = []): QcItemInput[] =>
  QC_SECTIONS.flatMap((s) => s.items.map((item) => ({ section: s.key, item, passed: !failed.includes(item), remarks: failed.includes(item) ? "Recheck" : null })));

describe("qc helpers", () => {
  it("scores the share of items passed", () => {
    expect(qcScore([{ passed: true }, { passed: true }, { passed: false }])).toBe(67);
    expect(qcScore([])).toBe(0);
  });
  it("decides place of supply and inter-state", () => {
    expect(placeOfSupply({ sellerStateId: "mh", customerGstinStateId: "ka", customerStateId: "mh" })).toEqual({ placeOfSupplyStateId: "ka", isInterState: true });
    expect(placeOfSupply({ sellerStateId: "mh", customerGstinStateId: null, customerStateId: null })).toEqual({ placeOfSupplyStateId: "mh", isInterState: false });
    expect(placeOfSupply({ sellerStateId: null, customerGstinStateId: "ka", customerStateId: null })).toEqual({ placeOfSupplyStateId: "ka", isInterState: false });
  });
});

describe.skipIf(!url)("quality control (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `qc-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let jobId = "";
  let woId = "";
  let inspectorId = "";
  let ctx: ServiceActor;

  const sheet = async () => (await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!;
  const stage = async () => (await db.select({ s: schema.job.stage }).from(schema.job).where(eq(schema.job.id, jobId)))[0]!.s;
  const tasks = () => db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, woId)).orderBy(asc(schema.workOrderTask.sortOrder));
  const finishTasks = async () => {
    for (const t of await tasks()) if (t.status !== "done") await db.transaction((tx) => setTaskStatus(tx, ctx, woId, t.id, "done"));
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "QC Inspector", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `QCT${stamp}`, name: "QC Test Garage" }).returning();
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [s] = await db.insert(schema.staff).values({ garageId, employeeCode: "EMP-0001", name: "Sunil Patil" }).returning();
    inspectorId = s!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Anil Deshmukh", phone: "+919822054321" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Hyundai", model: "Creta", registrationNo: "MH-14-CD-9012", registrationKey: "MH14CD9012", qrToken: `qr-qc-${stamp}` })
      .returning();
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "OF-1", name: "Oil filter", sellingPrice: 345_50, taxRate: 1800 }).returning();
    ctx = {
      user: { id: userId, name: "QC Inspector", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: inspectorId, name: "Sunil Patil", roleKey: null, roleName: "QC Inspector" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: p!.id, userId }, { quantity: "5", reason: "opening" }));
    const j = await db.transaction((tx) =>
      checkInVehicle(tx, ctx, { branchId, customerId: c!.id, vehicleId: v!.id, source: "walk_in", complaint: "Periodic service", odometerIn: 30500 }),
    );
    jobId = j.id;
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId,
        source: "manual",
        tasks: [{ title: "Periodic service" }],
        lines: [
          { kind: "part", partId: p!.id, description: "Oil filter", quantity: "1", unitPrice: 345_50, taxRate: 1800 },
          { kind: "service", description: "Periodic service", quantity: "1", unitPrice: 1999_00, discount: 199_00, taxRate: 1800 },
          { kind: "labour", description: "Wheel balancing", quantity: "1.5", unitPrice: 333_33, taxRate: 1800 },
        ],
      }),
    );
    woId = wo.id;
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("only checks sheets awaiting QC, with every item answered", async () => {
    await expect(db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: woId, inspectorStaffId: inspectorId, items: allItems() }))).rejects.toThrow(/only job cards awaiting QC/);
    await db.transaction((tx) => startWorkOrder(tx, ctx, woId));
    await finishTasks();
    await db.transaction((tx) => completeWork(tx, ctx, woId));
    await expect(db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: woId, inspectorStaffId: inspectorId, items: allItems().slice(1) }))).rejects.toThrow(QcError);
  });

  it("fail → rework task per failed item, sheet back in progress, visit in service", async () => {
    const r = await db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: woId, inspectorStaffId: inspectorId, items: allItems(["Oil level", "Horn and wipers"]) }));
    expect(r).toMatchObject({ result: "fail", attempt: 1, failed: 2, invoiceId: null });
    expect(await sheet()).toMatchObject({ status: "in_progress", isLocked: false });
    expect(await stage()).toBe("in_service");
    const rework = (await tasks()).filter((t) => t.title.startsWith("Rework"));
    expect(rework.map((t) => t.title)).toEqual(["Rework · Oil level", "Rework · Horn and wipers"]);
    expect(rework.every((t) => t.status === "pending" && t.action === "Recheck")).toBe(true);
    const [check] = await db.select().from(schema.qcCheck).where(eq(schema.qcCheck.workOrderId, woId));
    const total = QC_SECTIONS.reduce((n, s) => n + s.items.length, 0);
    expect(check).toMatchObject({ result: "fail", attempt: 1, inspectorStaffId: inspectorId, score: Math.round(((total - 2) / total) * 100) });
    const failed = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, "qc_failed")));
    expect(failed[0]!.message).toContain("Oil level");
    expect(await db.select().from(schema.invoice).where(eq(schema.invoice.jobId, jobId))).toHaveLength(0);
  });

  it("pass → sheet completed and locked, visit ready for delivery, one draft invoice with matching totals", async () => {
    await finishTasks();
    await db.transaction((tx) => completeWork(tx, ctx, woId));
    const r = await db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: woId, inspectorStaffId: inspectorId, items: allItems() }));
    expect(r).toMatchObject({ result: "pass", attempt: 2, score: 100 });
    const wo = await sheet();
    expect(wo).toMatchObject({ status: "completed", isLocked: true });
    expect(wo.completedAt).not.toBeNull();
    expect(await stage()).toBe("ready_for_delivery");

    const invoices = await db.select().from(schema.invoice).where(eq(schema.invoice.jobId, jobId));
    expect(invoices).toHaveLength(1);
    const inv = invoices[0]!;
    expect(inv).toMatchObject({ id: r.invoiceId, status: "draft", number: null, kind: "tax_invoice", customerName: "Anil Deshmukh", isInterState: false, branchId });

    const woLines = await db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId));
    const expected = documentTotals(woLines.map((l) => ({ quantity: toMilli(l.quantity) / 1000, unitPrice: l.unitPrice, discount: l.discount, taxRate: l.taxRate })));
    expect(inv).toMatchObject({ subtotal: expected.subtotal, discount: expected.discount, taxableAmount: expected.taxableAmount, cgst: expected.cgst, sgst: expected.sgst, igst: 0, roundOff: expected.roundOff, total: expected.total });
    expect(inv.total).toBe(wo.estimatedTotal);
    const invLines = await db.select().from(schema.invoiceLine).where(eq(schema.invoiceLine.invoiceId, inv.id));
    expect(invLines).toHaveLength(woLines.length);
    expect(invLines.reduce((n, l) => n + l.taxableAmount, 0)).toBe(inv.taxableAmount);
    expect(invLines.reduce((n, l) => n + l.cgst + l.sgst, 0)).toBe(inv.cgst + inv.sgst);

    // Idempotent: one draft per job.
    const again = await db.transaction((tx) => createDraftInvoiceFromWorkOrder(tx, ctx, woId));
    expect(again).toMatchObject({ id: inv.id, created: false });
    expect(await db.select().from(schema.invoice).where(eq(schema.invoice.jobId, jobId))).toHaveLength(1);
    expect(await db.select().from(schema.invoiceLine).where(eq(schema.invoiceLine.invoiceId, inv.id))).toHaveLength(woLines.length);

    // A completed sheet can't be checked again.
    await expect(db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: woId, inspectorStaffId: inspectorId, items: allItems() }))).rejects.toThrow(QcError);
  });
});
