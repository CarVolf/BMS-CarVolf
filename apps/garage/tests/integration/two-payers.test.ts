import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { issueInvoice, setPayLater, todayIST, voidInvoice } from "@bms-carvolf/core/features/invoices/billing";
import { reissueInvoice, saveInvoiceDraft } from "@bms-carvolf/core/features/invoices/drafts";
import { createDraftInvoiceFromWorkOrder } from "@bms-carvolf/core/features/invoices/service";
import { recordPayment } from "@bms-carvolf/core/features/payments/service";
import { listDeliveries } from "@bms-carvolf/core/features/delivery/queries";
import { billClearedSql, billHold, mainInvoice, type ReleaseInvoice } from "@bms-carvolf/core/features/delivery/release";
import { issueGatePass, setChecklistItem, verifyAtGate } from "@bms-carvolf/core/features/delivery/service";
import { MANUAL_CHECK_KEYS } from "@bms-carvolf/core/features/delivery/schemas";
import type { ServiceActor } from "@bms-carvolf/core/features/jobs/service";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({ ForbiddenError: class extends Error {}, assertCan: async () => session.ctx, requireModule: async () => session.ctx }));
vi.mock("next/cache", () => ({ updateTag: () => undefined, revalidateTag: () => undefined, revalidatePath: () => undefined, cacheTag: () => undefined, cacheLife: () => undefined }));
const sent = vi.hoisted(() => vi.fn<(mail: unknown) => Promise<object>>(async () => ({ ok: true })));
vi.mock("@bms-carvolf/core/server/email/send", () => ({ sendEmail: sent }));

const url = process.env.TEST_DATABASE_URL;

/* A job billed to an insurer and to the customer: who owes what, and when the car may leave. */
describe.skipIf(!url)("invoices with two payers (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `tp-${stamp}`;
  let garageId = "";
  let branchId = "";
  let insurerId = "";
  let ctx: ServiceActor;
  let seq = 0;

  type Row = Partial<typeof schema.invoice.$inferInsert>;
  const invoiceFor = async (jobId: string | null, customerId: string, payer: "customer" | "insurer", over: Row = {}) => {
    const total = over.total ?? 1000_00;
    const [inv] = await db
      .insert(schema.invoice)
      .values({ garageId, branchId, customerId, jobId, payer, insurerId: payer === "insurer" ? insurerId : null, customerName: payer === "insurer" ? "Safe Insurance Co" : "Ravi Sharma", customerGstin: payer === "insurer" ? "27AABCS1429B1ZX" : null, taxableAmount: total, subtotal: total, total, ...over })
      .returning();
    await db.insert(schema.invoiceLine).values({ invoiceId: inv!.id, kind: "labour", description: "Bumper repair", unitPrice: total, taxableAmount: total, total });
    return inv!.id;
  };
  const customer = async () => (await db.insert(schema.customer).values({ garageId, code: `CU-${++seq}`, name: `Ravi ${seq}`, phone: `+9198290${String(10000 + seq)}` }).returning({ id: schema.customer.id }))[0]!.id;
  const job = async (customerId: string, stage: "ready_for_delivery" | "delivered" = "ready_for_delivery") => {
    const n = ++seq;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: `RJ14TP${n}`, registrationKey: `RJ14TP${stamp}${n}`, qrToken: `tp-${stamp}-${n}` }).returning({ id: schema.vehicle.id });
    const [j] = await db.insert(schema.job).values({ garageId, branchId, jobNumber: `TP${stamp}_${n}`, customerId, vehicleId: v!.id, stage, odometerIn: 100 }).returning({ id: schema.job.id });
    const [wo] = await db.insert(schema.workOrder).values({ garageId, jobId: j!.id, number: `JC-${n}`, status: "completed", isLocked: true }).returning({ id: schema.workOrder.id });
    return { id: j!.id, woId: wo!.id };
  };
  /** A finished job with both invoices as drafts. */
  const split = async () => {
    const customerId = await customer();
    const j = await job(customerId);
    return { customerId, jobId: j.id, woId: j.woId, own: await invoiceFor(j.id, customerId, "customer", { total: 300_00 }), theirs: await invoiceFor(j.id, customerId, "insurer", { total: 700_00 }) };
  };
  const issue = (id: string) => db.transaction((tx) => issueInvoice(tx, ctx, id));
  const pay = (customerId: string, invoiceId: string, amount: number) => db.transaction((tx) => recordPayment(tx, ctx, { customerId, method: "cash", amount, allocations: [{ invoiceId, amount }] }));
  const cleared = async (jobId: string) => (await db.select({ on: billClearedSql }).from(schema.job).where(eq(schema.job.id, jobId)))[0]!.on;
  const tick = (jobId: string) => db.transaction((tx) => setChecklistItem(tx, ctx, jobId, "washed", true));
  const passFor = async (jobId: string) => {
    for (const k of MANUAL_CHECK_KEYS) await db.transaction((tx) => setChecklistItem(tx, ctx, jobId, k, true));
    return db.transaction((tx) => issueGatePass(tx, ctx, jobId, { receiverName: "Ravi", receiverPhone: "+919829012345", relation: "owner", odometerOut: 120 }));
  };
  const get = async (id: string) => (await db.select().from(schema.invoice).where(eq(schema.invoice.id, id)))[0]!;

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `TP${stamp}`, name: "Body Works", status: "active" }).returning({ id: schema.garage.id });
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "MAIN", name: "Main", isPrimary: true }).returning({ id: schema.branch.id });
    branchId = b!.id;
    const [i] = await db.insert(schema.insurer).values({ name: `Safe Insurance ${stamp}` }).returning({ id: schema.insurer.id });
    insurerId = i!.id;
    const branch = { id: branchId, name: "Main", code: "MAIN", isPrimary: true, products: ["garage", "inventory"] };
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: "Body Works", code: `TP${stamp}`, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Advisor", roleKey: "garage_admin", roleName: "Garage Admin" },
    } as ServiceActor;
    session.ctx = { ...ctx, branch, branches: [branch] };
  });
  afterAll(async () => {
    if (garageId) {
      for (const t of [schema.payment, schema.invoice, schema.job, schema.vehicle, schema.customer] as const) await db.delete(t).where(eq(t.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
      await db.delete(schema.insurer).where(eq(schema.insurer.id, insurerId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("gives the same answer in a query and in memory for every pair of invoices, and today's answer for one", async () => {
    const own: (Row | null)[] = [null, { status: "draft" }, { status: "issued" }, { status: "issued", paymentStatus: "partial", amountPaid: 1 }, { status: "issued", paymentStatus: "paid", amountPaid: 1000_00 }, { status: "issued", payLater: true }, { status: "issued", paymentStatus: "partial", amountPaid: 1, payLater: true }];
    const insurers = own.slice(0, 5);
    // The rule before there were two payers, word for word.
    const before = sql<boolean>`exists (select 1 from ${schema.invoice} where ${schema.invoice.jobId} = "job"."id" and ${schema.invoice.garageId} = "job"."garage_id" and ${schema.invoice.status} = 'issued' and (${schema.invoice.paymentStatus} = 'paid' or ${schema.invoice.payLater}))`;
    const customerId = await customer();
    for (const mine of own) {
      for (const theirs of insurers) {
        for (const voided of [false, true]) {
          const j = await job(customerId);
          const list: ReleaseInvoice[] = [];
          const add = async (payer: "customer" | "insurer", row: Row) => {
            await invoiceFor(j.id, customerId, payer, row);
            list.push({ status: "draft", paymentStatus: "unpaid", payLater: false, ...row, payer } as ReleaseInvoice);
          };
          if (voided) await add("customer", { status: "void" });
          if (mine) await add("customer", mine);
          if (theirs) await add("insurer", theirs);
          const [row] = await db.select({ now: billClearedSql, before }).from(schema.job).where(eq(schema.job.id, j.id));
          const what = JSON.stringify(list);
          expect(row!.now, what).toBe(billHold(list) === null);
          if (!theirs) expect(row!.now, `Garage job: ${what}`).toBe(row!.before);
          // Never gone with the customer owing, or with anything still a draft.
          const mayLeave = list.some((i) => i.status === "issued") && !list.some((i) => i.status === "draft" || (i.status === "issued" && i.payer === "customer" && i.paymentStatus !== "paid" && !i.payLater));
          expect(row!.now, what).toBe(mayLeave);
        }
      }
    }
  }, 60_000);

  it("holds the car until the customer has paid and the insurer is billed, whichever comes first", async () => {
    const a = await split();
    await expect(tick(a.jobId)).rejects.toThrow(/Issue its invoice first/);
    await issue(a.own);
    await pay(a.customerId, a.own, 300_00); // the customer is done; the insurer isn't billed yet
    expect(await cleared(a.jobId)).toBe(false);
    await expect(tick(a.jobId)).rejects.toThrow(/Issue the insurer's invoice first/);
    await issue(a.theirs);
    expect(await cleared(a.jobId)).toBe(true); // the insurer pays later, and that holds nothing

    const b = await split();
    await issue(b.theirs);
    await db.update(schema.invoice).set({ paymentStatus: "paid", amountPaid: 700_00 }).where(eq(schema.invoice.id, b.theirs)); // insurer paid in full
    expect(await cleared(b.jobId)).toBe(false);
    await expect(tick(b.jobId)).rejects.toThrow(/Issue its invoice first/);
    const { number } = await issue(b.own);
    await expect(tick(b.jobId)).rejects.toThrow(new RegExp(`waiting for payment on ${number}`));
    const inQueue = async () => (await listDeliveries(session.ctx as never, { page: 1, size: 100 }, "ready")).rows.find((r) => r.jobId === b.jobId);
    expect(await inQueue()).toBeUndefined();
    await db.transaction((tx) => setPayLater(tx, ctx, b.own, todayIST()));
    expect(await inQueue()).toMatchObject({ bill: "pay_later", balance: 300_00 }); // the customer's bill, not the insurer's
  });

  it("stops at the gate if either invoice is voided after the pass", async () => {
    for (const which of ["own", "theirs"] as const) {
      const s = await split();
      await issue(s.own);
      await issue(s.theirs);
      await db.transaction((tx) => setPayLater(tx, ctx, s.own, todayIST()));
      const pass = await passFor(s.jobId);
      await db.transaction((tx) => voidInvoice(tx, ctx, s[which], "Wrong amount"));
      expect(await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: pass.id, otp: pass.otp }))).toMatchObject({ released: false, reason: "revoked" });
    }
    // Back in debt by any other way than a void: the gate asks again.
    const s = await split();
    await issue(s.own);
    await issue(s.theirs);
    await pay(s.customerId, s.own, 300_00);
    const pass = await passFor(s.jobId);
    await db.update(schema.invoice).set({ paymentStatus: "partial", amountPaid: 100_00 }).where(eq(schema.invoice.id, s.own));
    expect(await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: pass.id, otp: pass.otp }))).toMatchObject({ released: false, reason: "unpaid" });
    await db.update(schema.invoice).set({ paymentStatus: "paid", amountPaid: 300_00 }).where(eq(schema.invoice.id, s.own));
    expect(await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: pass.id, otp: pass.otp }))).toMatchObject({ released: true });
  });

  it("never settles an insurer's invoice with a customer's money", async () => {
    const s = await split();
    await issue(s.own);
    const { number } = await issue(s.theirs);
    await expect(pay(s.customerId, s.theirs, 100_00)).rejects.toThrow(new RegExp(`${number} is owed by the insurer, not Ravi`));
    await expect(db.transaction((tx) => recordPayment(tx, ctx, { customerId: s.customerId, method: "cash", amount: 1000_00, allocations: [{ invoiceId: s.own, amount: 300_00 }, { invoiceId: s.theirs, amount: 700_00 }] }))).rejects.toThrow(/owed by the insurer/);
    await expect(db.transaction((tx) => setPayLater(tx, ctx, s.theirs, todayIST()))).rejects.toThrow(/Pay Later doesn't apply/);
    expect((await get(s.own)).amountPaid).toBe(0);
    // Nor can the database hold a payment from both, or from nobody.
    const row = { garageId, branchId, receiptNumber: `X-${++seq}`, method: "cash" as const, amount: 1 };
    await expect(db.insert(schema.payment).values({ ...row, customerId: s.customerId, insurerId })).rejects.toThrow();
    await expect(db.insert(schema.payment).values(row)).rejects.toThrow();
  });

  it("keeps one open invoice per payer, and voids and reissues each on its own", async () => {
    const s = await split();
    await expect(invoiceFor(s.jobId, s.customerId, "insurer")).rejects.toThrow();
    await expect(db.transaction((tx) => saveInvoiceDraft(tx, ctx, { invoiceId: s.theirs }, {} as never))).rejects.toThrow(/changed from its claim/);
    // Finishing the job card again refreshes the customer's draft and leaves the insurer's.
    const again = await db.transaction((tx) => createDraftInvoiceFromWorkOrder(tx, ctx, s.woId));
    expect(again).toMatchObject({ id: s.own, created: false });
    expect(await get(s.theirs)).toMatchObject({ status: "draft", total: 700_00, payer: "insurer" });
    await issue(s.theirs);
    await db.transaction((tx) => voidInvoice(tx, ctx, s.theirs, "Wrong office"));
    const { id } = await db.transaction((tx) => reissueInvoice(tx, ctx, s.theirs)); // the customer's draft doesn't block it
    expect(await get(id)).toMatchObject({ payer: "insurer", insurerId, customerName: "Safe Insurance Co", customerGstin: "27AABCS1429B1ZX", status: "draft" });
    await expect(db.transaction((tx) => reissueInvoice(tx, ctx, s.theirs))).rejects.toThrow(/already has a draft/);
  });

  it("shows customers' dues without the insurer's part, and counts both as revenue", async () => {
    const { listOutstanding, collectionsOverview } = await import("@bms-carvolf/core/features/payments/queries");
    const { invoicesForCustomer, invoiceStats, listInvoices, payableInvoicesFor } = await import("@bms-carvolf/core/features/invoices/queries");
    const { headline, pendingQueue } = await import("@bms-carvolf/core/features/overview/queries");
    const { periodRange } = await import("@bms-carvolf/core/features/payments/periods");
    const { loadBusinessAlerts } = await import("@bms-carvolf/core/features/notifications/alerts");
    const { getCustomer } = await import("@bms-carvolf/core/features/customers/queries");
    const { getCompletedJob, listCompleted, completedStats } = await import("@bms-carvolf/core/features/completed/queries");
    const old = "2026-01-01"; // long overdue, so it leads every list
    const at = { garageId, branchIds: [branchId] };
    const top = () => headline(at, periodRange("month", todayIST()), todayIST());
    const before = { pending: (await collectionsOverview("month")).pending.value, stats: await invoiceStats(), done: await completedStats(garageId, branchId, {} as never), top: await top() };
    const customerId = await customer();
    const j = await job(customerId, "delivered");
    const issued = { status: "issued" as const, dueDate: old, issuedAt: new Date() };
    const own = await invoiceFor(j.id, customerId, "customer", { ...issued, number: `A-${stamp}`, total: 300_00 });
    const theirs = await invoiceFor(j.id, customerId, "insurer", { ...issued, number: `B-${stamp}`, total: 700_00 });

    const out = await listOutstanding({ page: 1, size: 50 });
    const ids = out.rows.map((r) => r.id);
    expect(ids).toContain(own);
    expect(ids).not.toContain(theirs);
    expect(out.payables[customerId]!.map((p) => p.id)).toEqual([own]);
    expect((await payableInvoicesFor(customerId)).map((p) => p.id)).toEqual([own]);
    expect((await invoicesForCustomer(customerId)).map((i) => i.id)).toEqual([own]);
    expect((await collectionsOverview("month")).pending.value - before.pending).toBe(300_00);
    const stats = await invoiceStats();
    expect(stats.outstanding.value - before.stats.outstanding.value).toBe(300_00);
    expect(stats.issued.value - before.stats.issued.value).toBe(1000_00); // revenue counts both
    const now = await top();
    expect([now.pending.value - before.top.pending.value, now.revenue.value - before.top.revenue.value]).toEqual([300_00, 1000_00]);
    const queue = await pendingQueue(at, todayIST());
    expect(queue.map((q) => q.id)).toContain(own);
    expect(queue.map((q) => q.id)).not.toContain(theirs);
    const alert = (await loadBusinessAlerts({ garageId, branchId, access: { modules: ["payments"], permissions: { payments: ["view"] } } as never }, db)).find((a) => a.key === "overdue_invoices");
    expect(alert).toMatchObject({ title: "1 invoice overdue 30+ days", items: [{ id: own }] });
    expect(await getCustomer(customerId)).toMatchObject({ totalSpent: 300_00 });

    const list = async (payer?: string) => (await listInvoices({ page: 1, size: 50, q: stamp }, { payer })).rows.map((r) => [r.id, r.payer]).sort();
    expect(await list("insurer")).toContainEqual([theirs, "insurer"]);
    expect(await list("insurer")).not.toContainEqual([own, "customer"]);
    expect((await list()).length).toBeGreaterThanOrEqual(2);

    const row = (await listCompleted(garageId, branchId, {} as never, { page: 1, size: 50 })).rows.find((r) => r.id === j.id);
    expect(row).toMatchObject({ total: 1000_00, paid: 0, balance: 300_00, paymentState: "overdue" });
    await pay(customerId, own, 300_00);
    expect((await listCompleted(garageId, branchId, {} as never, { page: 1, size: 50 })).rows.find((r) => r.id === j.id)).toMatchObject({ balance: 0, paymentState: "paid" });
    const done = await completedStats(garageId, branchId, {} as never);
    expect(done.revenue - before.done.revenue).toBe(1000_00);
    expect(done.topSpender!.spent).toBe(300_00); // what a customer spent, not what their insurer did
    expect(await getCompletedJob(garageId, [branchId], j.id)).toMatchObject({ totals: { total: 1000_00, paid: 300_00, balance: 0 }, payable: [], invoices: [{ payer: "customer" }, { payer: "insurer" }] });
  });

  it("emails the customer their own invoice and never the insurer's", async () => {
    const { emailInvoice } = await import("@bms-carvolf/core/server/email/customer");
    await db.insert(schema.garageSetting).values({ garageId, key: "alerts", value: { events: { invoice_raised: { email: true } } } });
    const s = await split();
    await db.update(schema.customer).set({ email: "ravi@example.test" }).where(eq(schema.customer.id, s.customerId));
    await issue(s.own);
    await issue(s.theirs);
    sent.mockClear();
    await emailInvoice(garageId, s.theirs);
    expect(sent).not.toHaveBeenCalled();
    await emailInvoice(garageId, s.own);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]![0]).toMatchObject({ to: "ravi@example.test" });
  });

  it("picks the invoice that holds the car to show for a job", () => {
    const i = (payer: "customer" | "insurer", status: "draft" | "issued" | "void", paid = false): ReleaseInvoice => ({ payer, status, paymentStatus: paid ? "paid" : "unpaid", payLater: false });
    expect(mainInvoice([])).toBeNull();
    expect(mainInvoice([i("insurer", "draft"), i("customer", "issued")])).toMatchObject({ payer: "customer" });
    expect(mainInvoice([i("customer", "issued", true), i("insurer", "draft")])).toMatchObject({ payer: "insurer" });
    expect(mainInvoice([i("insurer", "issued"), i("customer", "issued", true)])).toMatchObject({ payer: "customer" });
    expect(mainInvoice([i("customer", "void")])).toBeNull();
  });

  it("stops the migration, naming the job, if a job already has two open invoices", async () => {
    const file = readFileSync(path.resolve(__dirname, "../../../../packages/database/drizzle/0065_invoice_payer.sql"), "utf8");
    const guard = file.split("--> statement-breakpoint").find((s) => s.includes("RAISE EXCEPTION"))!;
    const customerId = await customer();
    const j = await job(customerId);
    await invoiceFor(j.id, customerId, "customer");
    const twice = (open: boolean) =>
      db.transaction(async (tx) => {
        await tx.execute(sql.raw(`drop index "invoice_job_payer_open_uq"`));
        await tx.insert(schema.invoice).values({ garageId, branchId, customerId, jobId: j.id, customerName: "Ravi", status: open ? "draft" : "void" });
        await tx.execute(sql.raw(guard.replace('FROM "job" j\n  WHERE', `FROM "job" j\n  WHERE j."id" = '${j.id}' AND`)));
        throw new Error("passed");
      });
    await expect(twice(false)).rejects.toThrow("passed");
    await expect(twice(true)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/more than one open invoice: TP/) } });
  });
});
