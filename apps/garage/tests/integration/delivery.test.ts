import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { issueInvoice, setPayLater, todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { recordPayment } from "@bms-carvolf/core/features/payments/service";
import { returnWithoutRepair, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { listDeliveries } from "@bms-carvolf/core/features/delivery/queries";
import { DeliveryError, issueGatePass, reopenFromDelivery, returnWithoutRepairAtDelivery, setChecklistItem, verifyAtGate } from "@bms-carvolf/core/features/delivery/service";
import type { Access } from "@bms-carvolf/authorization/access";
import { MANUAL_CHECK_KEYS, type GatePassInput } from "@bms-carvolf/core/features/delivery/schemas";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("vehicle delivery (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `dlv-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let ctx: ServiceActor;
  let seq = 0;

  const pass: GatePassInput = {
    receiverName: "Ravi Sharma",
    receiverPhone: "+919829012345",
    relation: "owner",
    idProofType: "driving_licence",
    idProofLast4: "4821",
    odometerOut: 45_230,
  };

  /** A job ready for delivery with a completed job card and an issued invoice for ₹2,500. */
  async function readyJob(opts: { issue?: boolean } = {}) {
    seq += 1;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: `MH-12-AB-${3400 + seq}`, registrationKey: `MH12AB${3400 + seq}`, qrToken: `qrd-${stamp}-${seq}` })
      .returning();
    const [j] = await db
      .insert(schema.job)
      .values({ garageId, branchId, jobNumber: `DLV${stamp}_${String(seq).padStart(4, "0")}`, customerId, vehicleId: v!.id, stage: "ready_for_delivery", odometerIn: 45_210 })
      .returning();
    const [wo] = await db
      .insert(schema.workOrder)
      .values({ garageId, jobId: j!.id, number: `WO-${stamp}-${seq}`, status: "completed", isLocked: true })
      .returning();
    const [inv] = await db
      .insert(schema.invoice)
      .values({ garageId, branchId, customerId, jobId: j!.id, customerName: "Ravi Sharma", taxableAmount: 2500_00, subtotal: 2500_00, total: 2500_00 })
      .returning();
    await db.insert(schema.invoiceLine).values({ invoiceId: inv!.id, kind: "labour", description: "General service labour", unitPrice: 2500_00, taxableAmount: 2500_00, total: 2500_00 });
    if (opts.issue !== false) await db.transaction((tx) => issueInvoice(tx, ctx, inv!.id));
    return { jobId: j!.id, woId: wo!.id, invoiceId: inv!.id };
  }

  const tickAll = async (jobId: string) => {
    for (const k of MANUAL_CHECK_KEYS) await db.transaction((tx) => setChecklistItem(tx, ctx, jobId, k, true));
  };
  const pay = (invoiceId: string, amount = 2500_00) =>
    db.transaction((tx) => recordPayment(tx, ctx, { customerId, method: "upi", amount, allocations: [{ invoiceId, amount }] }));
  const issue = (jobId: string, input: GatePassInput = pass) => db.transaction((tx) => issueGatePass(tx, ctx, jobId, input));
  const getPass = async (id: string) => (await db.select().from(schema.gatePass).where(eq(schema.gatePass.id, id)))[0]!;
  const getJob = async (id: string) => (await db.select().from(schema.job).where(eq(schema.job.id, id)))[0]!;
  const getDelivery = async (jobId: string) => (await db.select().from(schema.delivery).where(eq(schema.delivery.jobId, jobId)))[0]!;

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Service Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `DLV${stamp}`, name: "Delivery Test Garage" }).returning();
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Service Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Service Advisor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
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
  });

  it("holds unpaid vehicles out of the delivery queue until the bill is paid or Pay Later", async () => {
    const qctx = { garage: { ...ctx.garage }, branch: { id: branchId, name: "Test Branch", code: "T1" }, branches: [{ id: branchId, name: "Test Branch", code: "T1", isPrimary: true, products: ["garage", "inventory"] as ("garage" | "inventory")[] }] };
    const params = { page: 1, size: 100 };
    const queued = async () => (await listDeliveries(qctx, params, "ready")).rows.map((r) => r.jobId);
    const unpaid = await readyJob();
    const draft = await readyJob({ issue: false });
    const credit = await readyJob();
    expect(await queued()).not.toContain(unpaid.jobId);
    expect(await queued()).not.toContain(draft.jobId);
    await pay(unpaid.invoiceId, 1000_00);
    expect(await queued()).not.toContain(unpaid.jobId);
    await pay(unpaid.invoiceId, 1500_00);
    await db.transaction((tx) => setPayLater(tx, ctx, credit.invoiceId, todayIST()));
    const after = await queued();
    expect(after).toContain(unpaid.jobId);
    expect(after).toContain(credit.jobId);
    expect(after).not.toContain(draft.jobId);
  });

  it("refuses a gate pass with an unticked item or an unsettled bill", async () => {
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    for (const k of MANUAL_CHECK_KEYS.slice(0, 3)) await db.transaction((tx) => setChecklistItem(tx, ctx, jobId, k, true));
    await expect(issue(jobId)).rejects.toThrow(/keys and service documents/i);

    // An unpaid vehicle is held under Payments: the handover can't start and no pass is issued.
    const other = await readyJob();
    await expect(tickAll(other.jobId)).rejects.toThrow(/waiting for payment/);
    await expect(issue(other.jobId)).rejects.toThrow(DeliveryError);
    await pay(other.invoiceId, 1000_00);
    await expect(tickAll(other.jobId)).rejects.toThrow(/waiting for payment/);

    const draftOnly = await readyJob({ issue: false });
    await expect(tickAll(draftOnly.jobId)).rejects.toThrow(/Issue its invoice first/);
    await expect(issue(draftOnly.jobId)).rejects.toThrow(DeliveryError);
    // Clearing a tick is always allowed; only ticking waits for payment.
    await db.transaction((tx) => setChecklistItem(tx, ctx, draftOnly.jobId, "washed", false));
  });

  it("allows Pay Later, validates the form and stores the OTP only as a hash", async () => {
    const { jobId, invoiceId } = await readyJob();
    await db.transaction((tx) => setPayLater(tx, ctx, invoiceId, todayIST()));
    await tickAll(jobId);
    await expect(issue(jobId, { ...pass, odometerOut: 45_000 })).rejects.toThrow(/Odometer out/);
    await expect(issue(jobId, { ...pass, idProofLast4: "123456789012" })).rejects.toThrow(/last 4/);

    const gp = await issue(jobId);
    expect(gp.number).toMatch(/^GP-\d{4}$/);
    expect(gp.otp).toMatch(/^\d{6}$/);
    const row = await getPass(gp.id);
    expect(row.otpHash).not.toContain(gp.otp);
    expect(JSON.stringify(row)).not.toContain(`"${gp.otp}"`);
    expect(row.otpHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.scanToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row).toMatchObject({ otpAttempts: 0, idProofLast4: "4821", verifiedAt: null, revokedAt: null });
    expect(row.otpExpiresAt.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect((await getDelivery(jobId)).status).toBe("gate_pass_issued");
    await expect(db.transaction((tx) => setChecklistItem(tx, ctx, jobId, "washed", false))).rejects.toThrow(/locked/);

    const ok = await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: gp.id, otp: gp.otp }));
    expect(ok).toMatchObject({ released: true, method: "otp" });
    expect(await getJob(jobId)).toMatchObject({ stage: "delivered" });
  });

  it("counts wrong OTPs and locks the pass at 5", async () => {
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const gp = await issue(jobId);
    const wrong = gp.otp === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const r = await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: gp.id, otp: wrong }));
      expect(r).toMatchObject({ released: false, reason: "mismatch", attemptsLeft: 5 - i });
      expect((await getPass(gp.id)).otpAttempts).toBe(i);
    }
    const fifth = await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: gp.id, otp: wrong }));
    expect(fifth).toMatchObject({ released: false, reason: "locked" });
    const locked = await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: gp.id, otp: gp.otp }));
    expect(locked).toMatchObject({ released: false, reason: "locked" });
    expect((await getPass(gp.id)).otpAttempts).toBe(5);
    expect((await getJob(jobId)).stage).toBe("ready_for_delivery");
  });

  it("refuses an expired OTP", async () => {
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const gp = await issue(jobId);
    await db.update(schema.gatePass).set({ otpExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.gatePass.id, gp.id));
    const r = await db.transaction((tx) => verifyAtGate(tx, ctx, { gatePassId: gp.id, otp: gp.otp }));
    expect(r).toMatchObject({ released: false, reason: "expired" });
    expect((await getPass(gp.id)).verifiedAt).toBeNull();
  });

  it("releases on the scan token and closes the visit", async () => {
    const { jobId, woId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const gp = await issue(jobId);
    const { scanToken } = await getPass(gp.id);
    const bad = await db.transaction((tx) => verifyAtGate(tx, ctx, { token: "not-a-real-token" }));
    expect(bad).toMatchObject({ released: false, reason: "not_found" });

    const r = await db.transaction((tx) => verifyAtGate(tx, ctx, { token: scanToken }));
    expect(r).toMatchObject({ released: true, method: "scan", number: gp.number });
    const j = await getJob(jobId);
    expect(j.stage).toBe("delivered");
    expect(j.closedAt).not.toBeNull();
    const [wo] = await db.select().from(schema.workOrder).where(eq(schema.workOrder.id, woId));
    expect(wo!.status).toBe("delivered");
    const d = await getDelivery(jobId);
    expect(d).toMatchObject({ status: "delivered", deliveredBy: userId });
    expect(await getPass(gp.id)).toMatchObject({ verifiedMethod: "scan", verifiedBy: userId });

    const again = await db.transaction((tx) => verifyAtGate(tx, ctx, { token: scanToken }));
    expect(again).toMatchObject({ released: false, reason: "used" });
  });

  it("revokes the old pass when a new one is issued", async () => {
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const first = await issue(jobId);
    const second = await issue(jobId, { ...pass, receiverName: "Anita Sharma", relation: "family" });
    expect(second.revoked).toEqual([first.number]);
    expect((await getPass(first.id)).revokedAt).not.toBeNull();
    expect((await getPass(second.id)).revokedAt).toBeNull();
    const { scanToken } = await getPass(first.id);
    const r = await db.transaction((tx) => verifyAtGate(tx, ctx, { token: scanToken }));
    expect(r).toMatchObject({ released: false, reason: "revoked" });
  });

  it("allows RWR at delivery until the gate pass is issued", async () => {
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const gp = await issue(jobId);
    await expect(db.transaction((tx) => returnWithoutRepairAtDelivery(tx, ctx, jobId, { reason: "cost_too_high" }))).rejects.toThrow(/gate pass is issued/);
    expect((await getPass(gp.id)).revokedAt).toBeNull();
    expect((await getJob(jobId)).stage).toBe("ready_for_delivery");
    // The job card's RWR goes through the same rule.
    await expect(db.transaction((tx) => returnWithoutRepair(tx, ctx, jobId, { reason: "cost_too_high" }))).rejects.toThrow(/gate pass is issued/);

    const before = await readyJob();
    await pay(before.invoiceId);
    const r = await db.transaction((tx) => returnWithoutRepairAtDelivery(tx, ctx, before.jobId, { reason: "cost_too_high" }));
    expect(r.revoked).toEqual([]);
    expect((await getJob(before.jobId)).stage).toBe("rwr");
    const [rwr] = await db.select().from(schema.rwrCase).where(and(eq(schema.rwrCase.jobId, before.jobId), eq(schema.rwrCase.garageId, garageId)));
    expect(rwr!.stage).toBe("delivery");
  });
  it("reopens from delivery only before the gate pass and the invoice, resetting the checklist", async () => {
    const admin: Access = { modules: ["job_sheets", "delivery"], permissions: { job_sheets: ["view", "edit", "settings"], delivery: ["view", "create", "edit"] } };
    const { jobId, invoiceId } = await readyJob();
    await pay(invoiceId);
    await tickAll(jobId);
    const gp = await issue(jobId);
    await expect(db.transaction((tx) => reopenFromDelivery(tx, { ...ctx, access: admin }, jobId, "Brake noise on test drive"))).rejects.toThrow(/gate pass is issued/);
    expect((await getPass(gp.id)).revokedAt).toBeNull();
    expect((await getDelivery(jobId)).status).toBe("gate_pass_issued");

    const issued = await readyJob();
    await expect(db.transaction((tx) => reopenFromDelivery(tx, { ...ctx, access: admin }, issued.jobId, "Brake noise on test drive"))).rejects.toThrow(/Void it before reopening/);

    const draft = await readyJob({ issue: false });
    await db.transaction((tx) => setChecklistItem(tx, ctx, draft.jobId, "washed", false));
    await db.transaction((tx) => reopenFromDelivery(tx, { ...ctx, access: admin }, draft.jobId, "Brake noise on test drive"));
    expect(await getDelivery(draft.jobId)).toMatchObject({ status: "ready", checklist: {} });
    expect((await getJob(draft.jobId)).stage).toBe("in_service");
  });
});
