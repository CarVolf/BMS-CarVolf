import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { overviewRange } from "@bms-carvolf/core/features/overview/periods";

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ ctx: null as unknown, rights: new Set<string>() }));

vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      if (!auth.ctx || !auth.rights.has(`${module}.${right}`)) throw new ForbiddenError();
      return auth.ctx;
    },
  };
});

/** Fixed "today" for the fixture; every timestamp below is relative to it, in India time. */
const TODAY = "2026-11-14";
const ist = (s: string) => new Date(`${s}+05:30`);

describe.skipIf(!url)("overview dashboard (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `ovw-test-${stamp}`;
  let garageId = "";
  let otherGarageId = "";
  let b1 = "";
  let b2 = "";
  let e1 = "";
  let e2 = "";
  let customerId = "";
  let seq = 0;
  const inv: Record<string, string> = {};
  let q: typeof import("@bms-carvolf/core/features/overview/queries");

  async function invoice(name: string, o: { total: number; paid?: number; issuedAt?: string; dueDate?: string | null; status?: "issued" | "void" | "draft"; branch?: string }) {
    const paid = o.paid ?? 0;
    const [row] = await db
      .insert(schema.invoice)
      .values({
        garageId,
        branchId: o.branch ?? b1,
        customerId,
        customerName: "Ravi Sharma",
        number: o.status === "draft" ? null : `INV/${stamp}/${++seq}`,
        status: o.status ?? "issued",
        total: o.total,
        subtotal: o.total,
        taxableAmount: o.total,
        amountPaid: paid,
        paymentStatus: paid >= o.total ? "paid" : paid > 0 ? "partial" : "unpaid",
        dueDate: o.dueDate ?? null,
        issuedAt: o.issuedAt ? ist(o.issuedAt) : null,
      })
      .returning();
    inv[name] = row!.id;
  }

  async function pay(amount: number, receivedAt: string, o: { status?: "received" | "bounced"; branch?: string } = {}) {
    await db.insert(schema.payment).values({
      garageId,
      branchId: o.branch ?? b1,
      customerId,
      receiptNumber: `RCT/${stamp}/${++seq}`,
      method: "upi",
      amount,
      status: o.status ?? "received",
      receivedAt: ist(receivedAt),
    });
  }

  async function visit(stage: (typeof schema.job.stage.enumValues)[number], sheet?: { status: (typeof schema.workOrder.status.enumValues)[number]; engineer?: string | null; startedAt?: string; completedAt?: string }, branch = b1) {
    const n = ++seq;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: `MH-12-OV-${n}`, registrationKey: `MH12OV${n}`, qrToken: `qr-ovw-${stamp}-${n}` })
      .returning();
    const [j] = await db.insert(schema.job).values({ garageId, branchId: branch, jobNumber: `OVW${stamp}_${String(n).padStart(4, "0")}`, customerId, vehicleId: v!.id, stage }).returning();
    if (!sheet) return { jobId: j!.id, woId: "" };
    const [wo] = await db
      .insert(schema.workOrder)
      .values({
        garageId,
        jobId: j!.id,
        number: `WO-${stamp}-${n}`,
        status: sheet.status,
        engineerStaffId: sheet.engineer ?? null,
        startedAt: sheet.startedAt ? ist(sheet.startedAt) : null,
        completedAt: sheet.completedAt ? ist(sheet.completedAt) : null,
      })
      .returning();
    return { jobId: j!.id, woId: wo!.id };
  }

  async function qc(woId: string, attempt: number, result: "pass" | "fail", checkedAt: string) {
    await db.insert(schema.qcCheck).values({ garageId, workOrderId: woId, attempt, result, checkedAt: ist(checkedAt) });
  }

  async function workCompleted(jobId: string, woId: string, at: string) {
    await db.insert(schema.jobEvent).values({ garageId, jobId, type: "work_completed", message: "Work complete", data: { workOrderId: woId }, createdAt: ist(at) });
  }

  beforeAll(async () => {
    q = await import("@bms-carvolf/core/features/overview/queries");
    await db.insert(schema.user).values({ id: userId, name: "Owner", email: `${userId}@example.test` });
    const [g, other] = await db
      .insert(schema.garage)
      .values([
        { code: `OVW${stamp}`, name: "Overview Test Garage" },
        { code: `OVX${stamp}`, name: "Other Garage" },
      ])
      .returning();
    garageId = g!.id;
    otherGarageId = other!.id;
    const [br1, br2] = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "T1", name: "Baner" },
        { garageId, code: "T2", name: "Wakad" },
      ])
      .returning();
    b1 = br1!.id;
    b2 = br2!.id;
    const [s1, s2] = await db
      .insert(schema.staff)
      .values([
        { garageId, employeeCode: "EMP-1", name: "Imran Shaikh" },
        { garageId, employeeCode: "EMP-2", name: "Suresh Patil" },
      ])
      .returning();
    e1 = s1!.id;
    e2 = s2!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;

    // Invoices at Baner.
    await invoice("overdue", { total: 10000_00, paid: 4000_00, issuedAt: "2026-11-10T11:00:00", dueDate: "2026-11-04" });
    await invoice("paid", { total: 5000_00, paid: 5000_00, issuedAt: "2026-11-12T11:00:00", dueDate: "2026-11-12" });
    await invoice("firstMinute", { total: 1000_00, issuedAt: "2026-11-01T00:15:00" }); // 31 Oct in UTC, November in India
    await invoice("lastMinute", { total: 2000_00, paid: 2000_00, issuedAt: "2026-10-31T23:30:00" }); // October in India
    await invoice("september", { total: 8000_00, issuedAt: "2026-09-15T11:00:00", dueDate: "2026-12-01" });
    await invoice("void", { total: 9999_00, issuedAt: "2026-11-11T11:00:00", status: "void" });
    await invoice("draft", { total: 7777_00, status: "draft" });
    // Wakad.
    await invoice("wakad", { total: 3000_00, issuedAt: "2026-11-05T11:00:00", dueDate: "2026-11-01", branch: b2 });

    await pay(4000_00, "2026-11-10T12:00:00");
    await pay(5000_00, "2026-11-12T12:00:00");
    await pay(2000_00, "2026-09-20T12:00:00");
    await pay(700_00, "2026-11-13T12:00:00", { status: "bounced" });
    await pay(1000_00, "2026-11-06T12:00:00", { branch: b2 });

    // Jobs at Baner.
    await visit("checked_in");
    await visit("in_service", { status: "in_progress", engineer: e1, startedAt: "2026-11-13T10:00:00" });
    await visit("in_service", { status: "awaiting_parts", engineer: e1, startedAt: "2026-11-13T11:00:00" });
    const g1 = await visit("quality_check", { status: "awaiting_qc", engineer: e2, startedAt: "2026-11-14T09:00:00" });
    await workCompleted(g1.jobId, g1.woId, "2026-11-14T10:00:00");
    // e2: started 10:00, work complete 12:00, QC fail, rework, work complete 14:00, QC pass 16:00 → 240 min.
    const c1 = await visit("ready_for_delivery", { status: "completed", engineer: e2, startedAt: "2026-11-05T10:00:00", completedAt: "2026-11-05T16:00:00" });
    await workCompleted(c1.jobId, c1.woId, "2026-11-05T12:00:00");
    await qc(c1.woId, 1, "fail", "2026-11-05T12:30:00");
    await workCompleted(c1.jobId, c1.woId, "2026-11-05T14:00:00");
    await qc(c1.woId, 2, "pass", "2026-11-05T16:00:00");
    // e1: no completion event recorded, so turnaround falls back to the QC pass: 09:00 → 11:00.
    const d1 = await visit("delivered", { status: "delivered", engineer: e1, startedAt: "2026-11-02T09:00:00", completedAt: "2026-11-02T11:00:00" });
    await qc(d1.woId, 1, "pass", "2026-11-02T11:00:00");
    // e1 in October: outside the period.
    const o1 = await visit("delivered", { status: "delivered", engineer: e1, startedAt: "2026-10-20T09:00:00", completedAt: "2026-10-21T09:00:00" });
    await qc(o1.woId, 1, "fail", "2026-10-20T18:00:00");
    await qc(o1.woId, 2, "pass", "2026-10-21T09:00:00");
    // No engineer: never in the engineer table, still an active job.
    await visit("in_service", { status: "received", engineer: null });
    // Cancelled visit: not in the workshop, sheet not active.
    await visit("cancelled", { status: "cancelled", engineer: e1 });
    // Wakad.
    await visit("estimate", { status: "in_progress", engineer: e2, startedAt: "2026-11-14T08:00:00" }, b2);

    // Activity log: 12 entries here, one in another garage.
    await db.insert(schema.activityLog).values(
      Array.from({ length: 12 }, (_, i) => ({ garageId, actorId: userId, actorLabel: "Owner (Garage Admin)", action: "update", entityType: "job", summary: `Change ${i + 1}`, createdAt: new Date(Date.UTC(2026, 10, 14, 0, i)) })),
    );
    await db.insert(schema.activityLog).values({ garageId: otherGarageId, action: "update", entityType: "job", summary: "Elsewhere", createdAt: new Date(Date.UTC(2026, 10, 14, 1)) });
  });

  afterAll(async () => {
    vi.useRealTimers();
    if (garageId) {
      await db.delete(schema.payment).where(eq(schema.payment.garageId, garageId));
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    if (otherGarageId) await db.delete(schema.garage).where(eq(schema.garage.id, otherGarageId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  const month = overviewRange("month", TODAY);
  const baner = () => ({ garageId, branchIds: [b1] });

  it("computes the headline numbers for a branch and period", async () => {
    const h = await q.headline(baner(), month, TODAY, db);
    expect(h.revenue).toEqual({ value: 16000_00, invoices: 3 }); // overdue + paid + first minute of November; not void, draft or Wakad
    expect(h.activeJobs).toEqual({ value: 4, awaitingParts: 1 });
    expect(h.workshop.value).toBe(6);
    expect(h.workshop.ready).toBe(1);
    expect(h.workshop.byStage).toEqual([
      { stage: "checked_in", n: 1 },
      { stage: "inspection", n: 0 },
      { stage: "estimate", n: 0 },
      { stage: "in_service", n: 3 },
      { stage: "quality_check", n: 1 },
      { stage: "ready_for_delivery", n: 1 },
    ]);
    expect(h.pending).toEqual({ value: 15000_00, invoices: 3, overdue: 1 });

    const last = await q.headline(baner(), overviewRange("last_month", TODAY), TODAY, db);
    expect(last.revenue).toEqual({ value: 2000_00, invoices: 1 }); // 11:30 pm IST on 31 Oct

    const all = await q.headline({ garageId, branchIds: [b1, b2] }, month, TODAY, db);
    expect(all.revenue).toEqual({ value: 19000_00, invoices: 4 });
    expect(all.workshop.value).toBe(7);
    expect(all.pending).toEqual({ value: 18000_00, invoices: 4, overdue: 2 });

    const elsewhere = await q.headline({ garageId: otherGarageId, branchIds: [b1] }, month, TODAY, db);
    expect(elsewhere).toMatchObject({ revenue: { value: 0, invoices: 0 }, activeJobs: { value: 0 }, workshop: { value: 0 }, pending: { value: 0, invoices: 0 } });
  });

  it("builds the six-month series of invoiced and collected", async () => {
    expect(await q.revenueSeries(baner(), TODAY, db)).toEqual([
      { month: "2026-06", invoiced: 0, collected: 0 },
      { month: "2026-07", invoiced: 0, collected: 0 },
      { month: "2026-08", invoiced: 0, collected: 0 },
      { month: "2026-09", invoiced: 8000_00, collected: 2000_00 },
      { month: "2026-10", invoiced: 2000_00, collected: 0 },
      { month: "2026-11", invoiced: 16000_00, collected: 9000_00 },
    ]);
  });

  it("lists the most overdue invoices first", async () => {
    const rows = await q.pendingQueue(baner(), TODAY, db);
    expect(rows.map((r) => [r.id, r.daysOverdue, r.due])).toEqual([
      [inv.overdue, 10, 6000_00],
      [inv.september, 0, 8000_00],
      [inv.firstMinute, 0, 1000_00],
    ]);
  });

  it("returns the garage's last ten activity entries, newest first", async () => {
    const rows = await q.recentActivity(garageId, db);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ summary: "Change 12", actor: "Owner (Garage Admin)" });
    expect(rows.map((r) => r.summary)).not.toContain("Elsewhere");
  });

  it("aggregates engineer performance for the period", async () => {
    const rows = (await q.engineerPerformance(baner(), month, db)).sort((a, b) => a.name.localeCompare(b.name));
    expect(rows).toEqual([
      { staffId: e1, name: "Imran Shaikh", completed: 1, active: 2, turnaroundMinutes: 120, qcAttempts: 1, qcFails: 0 },
      { staffId: e2, name: "Suresh Patil", completed: 1, active: 1, turnaroundMinutes: 240, qcAttempts: 2, qcFails: 1 },
    ]);
    const oct = (await q.engineerPerformance(baner(), overviewRange("last_month", TODAY), db)).find((r) => r.staffId === e1);
    expect(oct).toMatchObject({ completed: 1, active: 2, turnaroundMinutes: 24 * 60, qcAttempts: 2, qcFails: 1 });
    const all = await q.engineerPerformance({ garageId, branchIds: [b1, b2] }, month, db);
    expect(all.find((r) => r.staffId === e2)?.active).toBe(2);
  });
});
