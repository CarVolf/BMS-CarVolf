import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import { toMilli } from "@bms-carvolf/core/lib/quantity";
import type { Access } from "@bms-carvolf/authorization/access";
import { QC_SECTIONS } from "@bms-carvolf/core/config/checklists";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createWorkOrder, WorkOrderError } from "@bms-carvolf/core/features/job-sheets/service";
import { lineStockOf } from "@bms-carvolf/core/features/job-sheets/line-stock";
import {
  addRequestedService,
  addSheetLine,
  completeAwaitingQc,
  completeWork,
  pauseWorkOrder,
  raisePurchaseOrderForShortages,
  removeSheetLine,
  reopenWorkOrder,
  resumeWorkOrder,
  setTaskStatus,
  startWorkOrder,
} from "@bms-carvolf/core/features/job-sheets/workflow";
import { placePurchaseOrder, receivePurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/service";
import { submitQcCheck } from "@bms-carvolf/core/features/qc/service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("job cards workflow (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `js-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let pads = "";
  let oil = "";
  let jobId = "";
  let woId = "";
  let ctx: ServiceActor;
  const technician: Access = { modules: ["job_sheets", "qc"], permissions: { job_sheets: ["view", "edit"] } };
  const admin: Access = { modules: ["job_sheets", "qc"], permissions: { job_sheets: ["view", "create", "edit", "delete", "export", "settings"], qc: ["view", "create", "edit"] } };

  const level = async (partId: string) => {
    const l = await db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));
    return { onHand: toMilli(l.onHand) / 1000, reserved: toMilli(l.reserved) / 1000 };
  };
  const sheet = async () => (await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, woId)))[0]!;
  const stage = async () => (await db.select({ s: schema.job.stage }).from(schema.job).where(eq(schema.job.id, jobId)))[0]!.s;
  const lines = () => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId)).orderBy(asc(schema.workOrderLine.sortOrder));
  const tasks = () => db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, woId)).orderBy(asc(schema.workOrderTask.sortOrder));
  const events = async (type: string) => db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, type)));

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Workshop Lead", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `JST${stamp}`, name: "Job Card Test Garage" }).returning();
    garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Priya Kulkarni", phone: "+919822012345" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: "MH-12-AB-3456", registrationKey: "MH12AB3456", qrToken: `qr-js-${stamp}` })
      .returning();
    const [p1, p2] = await db
      .insert(schema.part)
      .values([
        { garageId, partNumber: "BP-SW-1", name: "Brake pads — front", sellingPrice: 1450_00, purchasePrice: 980_00, taxRate: 2800 },
        { garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00, purchasePrice: 400_00, taxRate: 1800 },
      ])
      .returning();
    pads = p1!.id;
    oil = p2!.id;
    await db.insert(schema.supplier).values({ garageId, name: "Pune Auto Spares", phone: "+919876543210", isDefault: true });
    ctx = {
      user: { id: userId, name: "Workshop Lead", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Workshop Lead", roleKey: null, roleName: "Workshop Lead" },
    };
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "1", reason: "opening" }));
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: oil, userId }, { quantity: "10", reason: "opening" }));
    const j = await db.transaction((tx) =>
      checkInVehicle(tx, ctx, { branchId, customerId: c!.id, vehicleId: v!.id, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }),
    );
    jobId = j.id;
    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId,
        source: "manual",
        tasks: [{ title: "Replace · Front Brake Pads", action: "replace" }],
        lines: [{ kind: "labour", description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800 }],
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

  it("starts the sheet and moves the visit into service", async () => {
    await db.transaction((tx) => startWorkOrder(tx, ctx, woId));
    const wo = await sheet();
    expect(wo.status).toBe("in_progress");
    expect(wo.startedAt).not.toBeNull();
    expect(await stage()).toBe("in_service");
    await expect(db.transaction((tx) => startWorkOrder(tx, ctx, woId))).rejects.toThrow(WorkOrderError);
  });

  it("pauses and resumes", async () => {
    await db.transaction((tx) => pauseWorkOrder(tx, ctx, woId, "Waiting for customer approval"));
    expect((await sheet()).status).toBe("paused");
    const [task] = await tasks();
    await expect(db.transaction((tx) => setTaskStatus(tx, ctx, woId, task!.id, "done"))).rejects.toThrow(/paused/);
    const r = await db.transaction((tx) => resumeWorkOrder(tx, ctx, woId));
    expect(r.status).toBe("in_progress");
  });

  it("every part gets a PO: a short part is tagged Out of Stock, and the receipt restocks the shelf and fills the line", async () => {
    // 1 of the 3 pads is on the shelf: the line holds 1 and waits for 2.
    const added = await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId: pads, description: "Brake pads — front", quantity: "3", unitPrice: 1450_00, taxRate: 2800 }));
    expect(added.pending).toBe(true);
    expect((await sheet()).status).toBe("awaiting_parts");
    expect(lineStockOf((await lines()).find((l) => l.partId === pads)!)).toBe("out_of_stock");

    // The draft PO is raised with the line, for the full quantity, in stock or not.
    const pos = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.workOrderId, woId));
    expect(pos).toHaveLength(1);
    expect(pos[0]).toMatchObject({ branchId, status: "draft" });
    const poLines = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, pos[0]!.id));
    expect(poLines.map((l) => [l.partId, toMilli(l.quantityOrdered)])).toEqual([[pads, 3000]]);
    expect(await events("po_raised")).toHaveLength(1);
    // Create PO has nothing left to add.
    await expect(db.transaction((tx) => raisePurchaseOrderForShortages(tx, ctx, woId))).rejects.toThrow(/already on/);

    await db.transaction((tx) => placePurchaseOrder(tx, ctx, pos[0]!.id));
    const r = await db.transaction((tx) => receivePurchaseOrder(tx, ctx, pos[0]!.id, [{ lineId: poLines[0]!.id, quantity: "3" }]));
    expect(r.reservedForJobs).toBe(1);
    const part = (await lines()).find((l) => l.partId === pads)!;
    expect(part.availability).toBe("reserved");
    expect(lineStockOf(part)).toBe("in_stock");
    expect(toMilli(part.reservedQuantity)).toBe(3000);
    // 1 opening + 3 received; 3 held for this card, 1 back on the shelf to replace the one it used.
    expect(await level(pads)).toEqual({ onHand: 4, reserved: 3 });
    expect((await sheet()).status).toBe("in_progress");
    expect(await events("part_reserved")).toHaveLength(1);
  });

  it("without a default supplier the job card still gets its draft PO (no supplier yet), and removing the part cancels the draft", async () => {
    await db.update(schema.supplier).set({ isDefault: false }).where(eq(schema.supplier.garageId, garageId));
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId: oil, description: "Engine Oil 5W-30", quantity: "2", unitPrice: 520_00, taxRate: 1800 }));
    expect(await events("po_not_raised")).toHaveLength(0);
    const oilLine = (await lines()).find((l) => l.partId === oil)!;
    expect(lineStockOf(oilLine)).toBe("in_stock");
    const [po] = await db
      .select()
      .from(schema.purchaseOrder)
      .where(and(eq(schema.purchaseOrder.workOrderId, woId), eq(schema.purchaseOrder.status, "draft")));
    expect(po!.supplierId).toBeNull();
    const ordered = await db.select().from(schema.purchaseOrderLine).where(eq(schema.purchaseOrderLine.purchaseOrderId, po!.id));
    expect(ordered.map((l) => [l.partId, toMilli(l.quantityOrdered)])).toEqual([[oil, 2000]]);
    // Nothing left for Create PO to add.
    await expect(db.transaction((tx) => raisePurchaseOrderForShortages(tx, ctx, woId))).rejects.toThrow(/already on/);
    await db.update(schema.supplier).set({ isDefault: true }).where(eq(schema.supplier.garageId, garageId));

    await db.transaction((tx) => removeSheetLine(tx, ctx, woId, oilLine.id));
    const [after] = await db.select().from(schema.purchaseOrder).where(eq(schema.purchaseOrder.id, po!.id));
    expect(after!.status).toBe("cancelled");
    expect(await events("po_cancelled")).toHaveLength(1);
    expect(await level(oil)).toEqual({ onHand: 10, reserved: 0 });
  });

  it("adds a requested service after the job card is made: a new item and a Work Requested line", async () => {
    const before = await db.select({ complaint: schema.job.complaint }).from(schema.job).where(eq(schema.job.id, jobId));
    await db.transaction((tx) => addRequestedService(tx, ctx, woId, "  Wiper   Blades Replace "));
    expect((await tasks()).map((t) => t.title)).toContain("Wiper Blades Replace");
    const [after] = await db.select({ complaint: schema.job.complaint }).from(schema.job).where(eq(schema.job.id, jobId));
    expect(after!.complaint).toBe([before[0]!.complaint?.trim(), "Wiper Blades Replace"].filter(Boolean).join("\n"));
    await expect(db.transaction((tx) => addRequestedService(tx, ctx, woId, "wiper blades replace"))).rejects.toThrow(/already in Requested Service/);
  });

  it("adds and removes an other charge: one line, no task, no stock", async () => {
    const taskCount = (await tasks()).length;
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "other", description: "Towing", quantity: "1", unitPrice: 1500_00, taxRate: 0 }));
    const towing = (await lines()).find((l) => l.description === "Towing")!;
    expect(towing).toMatchObject({ kind: "other", partId: null, unitPrice: 1500_00, taxRate: 0 });
    expect((await tasks()).length).toBe(taskCount);
    await db.transaction((tx) => removeSheetLine(tx, ctx, woId, towing.id));
    expect((await lines()).some((l) => l.description === "Towing")).toBe(false);
  });

  it("blocks Work Complete while a part is pending or a task is open", async () => {
    await db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "part", partId: oil, description: "Engine Oil 5W-30", quantity: "20", unitPrice: 520_00, taxRate: 1800 }));
    await expect(db.transaction((tx) => completeWork(tx, ctx, woId))).rejects.toThrow(/Waiting for a part: Engine Oil 5W-30/);
    const oilLine = (await lines()).find((l) => l.partId === oil)!;
    await db.transaction((tx) => removeSheetLine(tx, ctx, woId, oilLine.id));
    expect(await level(oil)).toEqual({ onHand: 10, reserved: 0 });

    await expect(db.transaction((tx) => completeWork(tx, ctx, woId))).rejects.toThrow(/items are not done|item is not done/);
    for (const t of await tasks()) {
      await db.transaction((tx) => setTaskStatus(tx, ctx, woId, t.id, t.title.startsWith("Brake service") ? "skipped" : "done"));
    }
  });

  it("Work Complete issues reserved parts and moves the visit to Quality Check", async () => {
    const r = await db.transaction((tx) => completeWork(tx, ctx, woId));
    expect(r.issued).toBe(1);
    expect((await sheet()).status).toBe("awaiting_qc");
    expect(await stage()).toBe("quality_check");
    expect(await level(pads)).toEqual({ onHand: 1, reserved: 0 });
    const part = (await lines()).find((l) => l.partId === pads)!;
    expect(part.availability).toBe("issued");
    const [movement] = await db
      .select()
      .from(schema.stockMovement)
      .where(and(eq(schema.stockMovement.garageId, garageId), eq(schema.stockMovement.reason, "used_in_service")));
    expect(movement).toMatchObject({ refType: "work_order_line", refId: part.id, partId: pads });
    expect(toMilli(movement!.quantity)).toBe(-3000);
    // A sheet waiting for QC can't take new lines.
    await expect(
      db.transaction((tx) => addSheetLine(tx, ctx, woId, { kind: "labour", description: "Extra labour", quantity: "1", unitPrice: 100_00, taxRate: 1800 })),
    ).rejects.toThrow(WorkOrderError);
  });

  it("reopen needs the Job Cards settings right and a reason", async () => {
    await db.transaction((tx) =>
      submitQcCheck(tx, ctx, {
        workOrderId: woId,
        inspectorStaffId: null,
        items: QC_SECTIONS.flatMap((s) => s.items.map((item) => ({ section: s.key, item, passed: true }))),
      }),
    );
    expect(await sheet()).toMatchObject({ status: "completed", isLocked: true });

    await expect(db.transaction((tx) => reopenWorkOrder(tx, { ...ctx, access: technician }, woId, "Customer reports noise"))).rejects.toThrow(/settings right/);
    await expect(db.transaction((tx) => reopenWorkOrder(tx, { ...ctx, access: admin }, woId, "  "))).rejects.toThrow(/reason/);
    await db.transaction((tx) => reopenWorkOrder(tx, { ...ctx, access: admin }, woId, "Customer reports noise"));
    expect(await sheet()).toMatchObject({ status: "in_progress", isLocked: false, reopenCount: 1, completedAt: null });
    expect(await stage()).toBe("in_service");
  });

  const invoices = () => db.select().from(schema.invoice).where(eq(schema.invoice.jobId, jobId));

  it("QC switched off: a sheet left waiting for QC is completed and invoiced", async () => {
    await db.transaction((tx) => completeWork(tx, ctx, woId, { qc: true }));
    expect((await sheet()).status).toBe("awaiting_qc");
    await expect(db.transaction((tx) => completeAwaitingQc(tx, ctx, woId, { qc: true }))).rejects.toThrow(/Complete the QC check/);
    const r = await db.transaction((tx) => completeAwaitingQc(tx, ctx, woId, { qc: false }));
    expect(r.invoiceId).toBeTruthy();
    expect(await sheet()).toMatchObject({ status: "completed", isLocked: true });
    expect(await stage()).toBe("ready_for_delivery");
    expect((await invoices()).map((i) => i.status)).toEqual(["draft"]);
  });

  it("QC switched off: Work Complete completes the sheet, readies the visit and drafts one invoice", async () => {
    await db.transaction((tx) => reopenWorkOrder(tx, { ...ctx, access: admin }, woId, "Add wiper blades"));
    const r = await db.transaction((tx) => completeWork(tx, ctx, woId, { qc: false }));
    expect(r).toMatchObject({ completed: true });
    expect(await sheet()).toMatchObject({ status: "completed", isLocked: true });
    expect(await stage()).toBe("ready_for_delivery");
    const done = await events("work_completed");
    expect(done.filter((e) => (e.data as { qcSkipped?: boolean } | null)?.qcSkipped)).toHaveLength(2);
    // Same visit, same draft: re-completing replaces its lines instead of adding a second invoice.
    expect(await invoices()).toHaveLength(1);
    await expect(db.transaction((tx) => completeAwaitingQc(tx, ctx, woId, { qc: false }))).rejects.toThrow(/only sheets waiting for QC/);
  });
});
