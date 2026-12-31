import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { completedFilterQuery, parseCompletedFilters, type CompletedFilters } from "@bms-carvolf/core/features/completed/schemas";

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

describe("completed filters", () => {
  const now = new Date("2026-11-14T06:00:00Z");
  it("defaults to this year in India and round-trips", () => {
    expect(parseCompletedFilters({}, now)).toMatchObject({ year: 2026, payment: undefined });
    // ?service= is no longer a filter: an old link with it lists everything.
    expect(parseCompletedFilters({ year: "all", payment: "overdue", service: "nope" }, now)).toEqual({ year: null, technician: undefined, payment: "overdue", q: undefined });
    expect(parseCompletedFilters({}, new Date("2026-12-31T19:00:00Z")).year).toBe(2027); // already 1 Jan in India
    expect(completedFilterQuery({ year: 2025, payment: "paid" }, now)).toBe("year=2025&payment=paid");
    expect(completedFilterQuery({ year: 2026 }, now)).toBe("");
  });
});

describe.skipIf(!url)("completed jobs (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `cmp-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let otherBranchId = "";
  let e1 = "";
  let e2 = "";
  let s1 = "";
  let seq = 0;
  const jobs: Record<string, string> = {};
  const invoices: Record<string, string> = {};
  let q: typeof import("@bms-carvolf/core/features/completed/queries");

  async function customer(name: string) {
    const [c] = await db.insert(schema.customer).values({ garageId, code: `CU-${++seq}`, name, phone: `+9198290${String(10000 + seq)}` }).returning();
    return c!.id;
  }

  async function visit(
    name: string,
    o: {
      customerId: string;
      deliveredAt?: string;
      stage?: (typeof schema.job.stage.enumValues)[number];
      branch?: string;
      engineer?: string;
      service?: string;
      invoice?: { total: number; paid: number; dueDate: string };
      voidInvoice?: number;
    },
  ) {
    const n = ++seq;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: o.customerId, make: "Hyundai", model: "Creta SX", registrationNo: `MH-12-CS-${n}`, registrationKey: `MH12CS${n}`, qrToken: `qr-cmp-${stamp}-${n}` })
      .returning();
    const stage = o.stage ?? "delivered";
    const [j] = await db
      .insert(schema.job)
      .values({ garageId, branchId: o.branch ?? branchId, jobNumber: `CMP${stamp}_${String(n).padStart(4, "0")}`, customerId: o.customerId, vehicleId: v!.id, stage, closedAt: o.deliveredAt ? new Date(o.deliveredAt) : null })
      .returning();
    jobs[name] = j!.id;
    if (o.deliveredAt) await db.insert(schema.delivery).values({ garageId, jobId: j!.id, status: "delivered", deliveredAt: new Date(o.deliveredAt) });
    const [wo] = await db
      .insert(schema.workOrder)
      .values({ garageId, jobId: j!.id, number: `WO-${stamp}-${n}`, status: "delivered", engineerStaffId: o.engineer ?? null })
      .returning();
    await db.insert(schema.workOrderLine).values([
      { workOrderId: wo!.id, kind: "service", garageServiceId: o.service ?? null, description: "General service", unitPrice: 2500_00, taxableAmount: 2500_00, total: 2500_00, sortOrder: 0 },
      { workOrderId: wo!.id, kind: "part", description: "Oil filter", quantity: "1", unitPrice: 450_00, taxableAmount: 450_00, total: 450_00, sortOrder: 1 },
    ]);
    if (o.invoice) {
      const { total, paid, dueDate } = o.invoice;
      const [inv] = await db
        .insert(schema.invoice)
        .values({
          garageId,
          branchId: o.branch ?? branchId,
          jobId: j!.id,
          customerId: o.customerId,
          customerName: name,
          number: `INV/${stamp}/${n}`,
          status: "issued",
          total,
          subtotal: total,
          taxableAmount: total,
          amountPaid: paid,
          paymentStatus: paid >= total ? "paid" : paid > 0 ? "partial" : "unpaid",
          dueDate,
          issuedAt: new Date(o.deliveredAt ?? Date.now()),
        })
        .returning();
      invoices[name] = inv!.id;
    }
    if (o.voidInvoice) {
      await db.insert(schema.invoice).values({ garageId, branchId, jobId: j!.id, customerId: o.customerId, customerName: name, number: `INV/${stamp}/V${n}`, status: "void", total: o.voidInvoice });
    }
    return j!.id;
  }

  const f = (extra: Partial<CompletedFilters> = {}): CompletedFilters => ({ year: 2026, ...extra });

  beforeAll(async () => {
    q = await import("@bms-carvolf/core/features/completed/queries");
    await db.insert(schema.user).values({ id: userId, name: "Accountant", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `CMP${stamp}`, name: "Completed Test Garage" }).returning();
    garageId = g!.id;
    const [b, b2] = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "T1", name: "Baner" },
        { garageId, code: "T2", name: "Wakad" },
      ])
      .returning();
    branchId = b!.id;
    otherBranchId = b2!.id;
    const [st1, st2] = await db
      .insert(schema.staff)
      .values([
        { garageId, employeeCode: "EMP-1", name: "Imran Shaikh" },
        { garageId, employeeCode: "EMP-2", name: "Suresh Patil" },
      ])
      .returning();
    e1 = st1!.id;
    e2 = st2!.id;
    const [svc] = await db.insert(schema.garageService).values({ garageId, name: "Periodic Service", price: 2500_00, minutes: 120 }).returning();
    s1 = svc!.id;

    const ravi = await customer("Ravi Sharma");
    const priya = await customer("Priya Kulkarni");
    const fleet = await customer("@Fleet Co");
    await visit("j1", { customerId: ravi, deliveredAt: "2026-03-10T10:00:00+05:30", engineer: e1, service: s1, invoice: { total: 10000_00, paid: 10000_00, dueDate: "2026-03-10" } });
    await visit("j2", { customerId: ravi, deliveredAt: "2026-06-05T10:00:00+05:30", engineer: e2, invoice: { total: 5000_00, paid: 2000_00, dueDate: "2099-01-01" }, voidInvoice: 9999_00 });
    await visit("j3", { customerId: priya, deliveredAt: "2026-10-01T10:00:00+05:30", engineer: e1, service: s1, invoice: { total: 20000_00, paid: 0, dueDate: "2020-01-01" } });
    await visit("j4", { customerId: priya, deliveredAt: "2025-12-31T20:00:00+05:30", invoice: { total: 3000_00, paid: 0, dueDate: "2099-01-01" } });
    await visit("j5", { customerId: fleet, deliveredAt: "2026-07-01T10:00:00+05:30" });
    await visit("ready", { customerId: ravi, stage: "ready_for_delivery", invoice: { total: 700_00, paid: 0, dueDate: "2099-01-01" } });
    await visit("other", { customerId: ravi, deliveredAt: "2026-05-01T10:00:00+05:30", branch: otherBranchId, invoice: { total: 900_00, paid: 0, dueDate: "2099-01-01" } });

    const [pay] = await db
      .insert(schema.payment)
      .values({ garageId, branchId, customerId: ravi, receiptNumber: `RCT/${stamp}/1`, method: "upi", amount: 2000_00, receivedBy: userId })
      .returning();
    await db.insert(schema.paymentAllocation).values({ paymentId: pay!.id, invoiceId: invoices.j2!, amount: 2000_00 });
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.payment).where(eq(schema.payment.garageId, garageId));
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("lists delivered jobs with total, paid, balance and payment state per job", async () => {
    const { rows, total } = await q.listCompleted(garageId, branchId, f(), { page: 1, size: 25 }, db);
    expect(total).toBe(4);
    expect(rows.map((r) => r.id)).toEqual([jobs.j3, jobs.j5, jobs.j2, jobs.j1]); // newest delivery first
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[jobs.j1!]).toMatchObject({ total: 10000_00, paid: 10000_00, balance: 0, paymentState: "paid", technician: "Imran Shaikh" });
    expect(by[jobs.j2!]).toMatchObject({ total: 5000_00, paid: 2000_00, balance: 3000_00, paymentState: "partial", technician: "Suresh Patil" });
    expect(by[jobs.j3!]).toMatchObject({ total: 20000_00, paid: 0, balance: 20000_00, paymentState: "overdue" });
    expect(by[jobs.j5!]).toMatchObject({ total: 0, paid: 0, balance: 0, paymentState: "not_invoiced", technician: null });
    expect(by[jobs.j1!]!.completedAt).toBe("2026-03-10T04:30:00.000Z");
  });

  it("filters by year (India time), technician, payment and search", async () => {
    const ids = async (x: Partial<CompletedFilters>) => (await q.listCompleted(garageId, branchId, f(x), { page: 1, size: 25 }, db)).rows.map((r) => r.id).sort();
    expect(await ids({ year: 2025 })).toEqual([jobs.j4]); // 31 Dec 2025, 8 pm IST
    expect(await ids({ year: null })).toHaveLength(5);
    expect(await ids({ technician: e1 })).toEqual([jobs.j1, jobs.j3].sort());
    expect(await ids({ payment: "overdue" })).toEqual([jobs.j3]);
    expect(await ids({ payment: "partial" })).toEqual([jobs.j2]);
    expect(await ids({ payment: "not_invoiced" })).toEqual([jobs.j5]);
    expect(await ids({ year: null, payment: "unpaid" })).toEqual([jobs.j4]);
    expect(await ids({ q: "Priya" })).toEqual([jobs.j3]);
  });

  it("computes period stats: completed, revenue and top customers", async () => {
    const s = await q.completedStats(garageId, branchId, f(), db);
    expect(s).toEqual({
      completed: 4,
      revenue: 35000_00,
      topVisitor: { name: "Ravi Sharma", visits: 2 },
      topSpender: { name: "Priya Kulkarni", spent: 20000_00 },
    });
    const all = await q.completedStats(garageId, branchId, f({ year: null }), db);
    expect(all).toMatchObject({ completed: 5, revenue: 38000_00, topSpender: { name: "Priya Kulkarni", spent: 23000_00 } });
    const none = await q.completedStats(garageId, branchId, f({ year: 2024 }), db);
    expect(none).toEqual({ completed: 0, revenue: 0, topVisitor: null, topSpender: null });
  });

  it("loads the detail with lines, documents and payments", async () => {
    const d = await q.getCompletedJob(garageId, [branchId], jobs.j2!, db);
    expect(d!.totals).toEqual({ total: 5000_00, paid: 2000_00, balance: 3000_00 });
    expect(d!.payable).toHaveLength(1);
    expect(d!.invoices.map((i) => i.status).sort()).toEqual(["issued", "void"]);
    expect(d!.lines.map((l) => l.kind)).toEqual(["service", "part"]);
    expect(d!.payments).toEqual([expect.objectContaining({ amount: 2000_00, method: "upi" })]);
    expect(await q.getCompletedJob(garageId, [branchId], jobs.ready!, db)).toBeNull();
    expect(await q.getCompletedJob(garageId, [otherBranchId], jobs.j2!, db)).toBeNull();
  });
});
