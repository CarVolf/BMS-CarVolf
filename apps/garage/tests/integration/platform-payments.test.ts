import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { newQrToken } from "@bms-carvolf/core/features/vehicles/qr-token";

/*
 * Payments to CarVolf: only a Super Admin sets the account and confirms; amounts come from the
 * server; nothing unlocks before a payment is confirmed; one reference confirms one payment.
 */
const url = process.env.TEST_DATABASE_URL;

vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/server", async (original) => ({ ...(await original<object>()), connection: async () => undefined }));

const h = vi.hoisted(() => ({ platform: null as unknown, garage: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const platform = async (area?: string, opts: { superAdmin?: boolean } = {}) => {
    const ctx = h.platform as { platform: { role: string; areas: string[] } } | null;
    if (!ctx || (area && !ctx.platform.areas.includes(area))) throw new ForbiddenError("No access.");
    if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
    return ctx;
  };
  const garage = async () => {
    if (!h.garage) throw new ForbiddenError("No access.");
    return h.garage;
  };
  return { ForbiddenError, assertPlatform: platform, requirePlatform: platform, assertCan: garage, requireModule: garage };
});

describe.skipIf(!url)("payments to CarVolf (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `pay-test-${stamp}`;
  const reg = `MH 12 PY ${stamp.slice(-4)}`;
  const qrToken = newQrToken();
  const ACCOUNT = { payeeName: "CarVolf Technologies", upiId: "carvolf@hdfcbank", bankName: "HDFC Bank", accountNumber: "50100123451234", ifsc: "HDFC0001234" };
  let n = 0;
  /** A fresh 12-digit UPI reference. */
  const utr = () => `${stamp}${String(++n).padStart(4, "0")}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let vehicleId = "";
  const plans: { id: string; name: string }[] = [];
  let admin: typeof import("@bms-carvolf/core/features/platform/payments/actions");
  let open: typeof import("@bms-carvolf/core/features/platform/payments/public-actions");
  let owner: typeof import("@bms-carvolf/core/features/platform/payments/garage-actions");
  let q: typeof import("@bms-carvolf/core/features/platform/payments/queries");
  let approvals: typeof import("@bms-carvolf/core/features/platform/approvals/queries");

  const signIn = (role: "admin" | "super_admin") => {
    h.platform = { user: { id: userId, name: "Payment Tester", email: `${userId}@example.test` }, platform: { role, areas: ["garages", "approvals", "plans", "branding"] }, garage: null, staff: null };
  };
  const byToken = async (token: string) => (await db.select().from(schema.platformPayment).where(eq(schema.platformPayment.token, token)))[0]!;
  const visit = (number: number, day: Date) =>
    db.insert(schema.job).values({ garageId, branchId, jobNumber: `PY${stamp}_${number}`, customerId, vehicleId, stage: "delivered", checkedInAt: day });
  const buy = async () => {
    const r = await open.buyServiceHistory(qrToken, { name: "Asha Kulkarni", phone: "98290 12345" });
    if (!r.ok) throw new Error(r.message);
    return r.data.token;
  };

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Payment Tester", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `PY${stamp}`, name: `Shree Motors ${stamp}`, status: "active", requiresApproval: false }).returning();
    garageId = g!.id;
    h.garage = { user: { id: userId, name: "Owner" }, garage: { id: garageId, name: g!.name, code: g!.code, status: "active" }, staff: { id: "", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" } };
    const [b] = await db.insert(schema.branch).values({ garageId, code: "B1", name: "Baner" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: reg.replace(/\W/g, ""), qrToken }).returning();
    vehicleId = v!.id;
    await visit(1, new Date("2026-01-10T05:00:00Z"));
    await visit(2, new Date("2026-06-10T05:00:00Z"));
    plans.push(
      ...(await db
        .insert(schema.plan)
        .values([
          { code: `pay_a_${stamp}`, name: `Professional ${stamp}`, priceMonthly: 2_999_00, priceYearly: 2_490_00 },
          { code: `pay_b_${stamp}`, name: `Business ${stamp}`, priceMonthly: 5_999_00, priceYearly: 4_990_00 },
          { code: `pay_c_${stamp}`, name: `Enterprise ${stamp}` },
        ])
        .returning({ id: schema.plan.id, name: schema.plan.name })),
    );
    [admin, open, owner, q, approvals] = await Promise.all([
      import("@bms-carvolf/core/features/platform/payments/actions"),
      import("@bms-carvolf/core/features/platform/payments/public-actions"),
      import("@bms-carvolf/core/features/platform/payments/garage-actions"),
      import("@bms-carvolf/core/features/platform/payments/queries"),
      import("@bms-carvolf/core/features/platform/approvals/queries"),
    ]);
  });

  beforeEach(async () => {
    // Every case shares one address, so the public limits would add up across them.
    await db.delete(schema.rateLimit);
    signIn("super_admin");
    expect((await admin.saveReceivingAccount(ACCOUNT)).ok).toBe(true);
  });

  afterAll(async () => {
    await db.delete(schema.platformPayment).where(eq(schema.platformPayment.garageId, garageId));
    await db.delete(schema.platformPayment).where(inArray(schema.platformPayment.payerName, ["Asha Kulkarni", "Ravi Sharma"]));
    await db.delete(schema.platformSetting).where(eq(schema.platformSetting.key, "receiving_account"));
    await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
    await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await db.delete(schema.plan).where(inArray(schema.plan.id, plans.map((p) => p.id)));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("lets only a Super Admin set the account, request, confirm, reject or cancel", async () => {
    const token = await buy();
    await open.submitPaymentReference(token, { method: "upi", reference: utr() });
    const { id } = await byToken(token);
    signIn("admin");
    expect(await admin.saveReceivingAccount({ ...ACCOUNT, upiId: "someone@else" })).toMatchObject({ ok: false });
    expect(await admin.requestPayment({ payerType: "other", payerName: "Ravi Sharma", description: "X", amount: "10" })).toMatchObject({ ok: false });
    expect(await admin.confirmPaymentAction(id)).toMatchObject({ ok: false });
    expect(await admin.rejectPaymentAction(id, { note: "No" })).toMatchObject({ ok: false });
    expect(await admin.cancelPaymentAction(id)).toMatchObject({ ok: false });
    await expect(q.listPayments("all", undefined, 1, 25)).rejects.toThrow();
    expect((await byToken(token)).status).toBe("submitted");
  });

  it("masks the account number in the activity log", async () => {
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, "receiving_account"), eq(schema.activityLog.actorId, userId)));
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain("50100123451234");
  });

  it("takes no payments without an account", async () => {
    expect((await admin.saveReceivingAccount({ payeeName: "", upiId: "", bankName: "", accountNumber: "", ifsc: "" })).ok).toBe(true);
    expect(await q.acceptsPayments()).toBe(false);
    expect(await open.buyServiceHistory(qrToken, { name: "Asha Kulkarni", phone: "9829012345" })).toMatchObject({ ok: false });
    expect(await admin.requestPayment({ payerType: "other", payerName: "Ravi Sharma", description: "X", amount: "10" })).toMatchObject({ ok: false });
  });

  it("opens the bought history only on the buyer's link, only once confirmed, up to that day", async () => {
    // A price sent by the browser is ignored.
    const r = await open.buyServiceHistory(qrToken, { name: "Asha Kulkarni", phone: "9829012345", amount: 1 } as never);
    if (!r.ok) throw new Error(r.message);
    const token = r.data.token;
    const page = await q.getPayPage(token);
    expect(page).toMatchObject({ status: "awaiting", amount: 149_00, history: null, payTo: { upiId: "carvolf@hdfcbank", accountNumber: "50100123451234" } });
    expect(page!.payTo!.upiUrl).toContain("am=149.00");
    expect(JSON.stringify(page)).not.toMatch(/Asha|9829012345/);

    const { id } = await byToken(token);
    expect(await admin.confirmPaymentAction(id)).toMatchObject({ ok: false }); // nothing entered yet
    const reference = utr();
    expect(await open.submitPaymentReference(token, { method: "upi", reference })).toMatchObject({ ok: true });
    expect(await open.submitPaymentReference(token, { method: "upi", reference: utr() })).toMatchObject({ ok: false });
    expect(await q.getPayPage(token)).toMatchObject({ status: "submitted", history: null, payTo: null });

    expect(await admin.confirmPaymentAction(id)).toMatchObject({ ok: true });
    expect(await admin.confirmPaymentAction(id)).toMatchObject({ ok: false }); // once only
    await visit(3, new Date(Date.now() + 864e5));
    const paid = await q.getPayPage(token);
    expect(paid!.history!.visits.map((v) => v.jobNumber)).toEqual([`PY${stamp}_2`, `PY${stamp}_1`]);
    expect((await byToken(token)).paidTo).toMatchObject({ accountNumber: "•••• 1234" });

    // The sticker shows no more than before, and its token opens no payment page.
    const { getPublicVehicle } = await import("@bms-carvolf/core/features/vehicles/history");
    expect(await getPublicVehicle(qrToken)).not.toHaveProperty("history");
    expect(await q.getPayPage(qrToken)).toBeNull();
    expect((await q.getPayPage(await buy()))!.history).toBeNull();
  });

  it("confirms one payment per reference, and flags a repeated one", async () => {
    const [a, b] = [await buy(), await buy()];
    const reference = utr();
    // Both may claim it: the first to type a reference can't block the real payer.
    expect((await open.submitPaymentReference(a, { method: "upi", reference })).ok).toBe(true);
    expect((await open.submitPaymentReference(b, { method: "upi", reference })).ok).toBe(true);
    const flagged = (await q.listPayments("submitted", reference, 1, 25)).rows;
    expect(flagged.map((r) => r.repeated)).toEqual([true, true]);
    const before = await q.paymentTotals();
    expect((await admin.confirmPaymentAction((await byToken(a)).id)).ok).toBe(true);
    const after = await q.paymentTotals();
    const amount = (await byToken(a)).amount;
    expect(after.confirmed - before.confirmed).toBe(amount);
    expect(after.confirmedThisMonth - before.confirmedThisMonth).toBe(amount);
    expect(before.toConfirm - after.toConfirm).toBe(amount);
    expect(after.notPaidYet).toBe(before.notPaidYet);
    expect(await admin.confirmPaymentAction((await byToken(b)).id)).toMatchObject({ ok: false, message: expect.stringContaining(reference) });
    expect(await open.submitPaymentReference(await buy(), { method: "upi", reference })).toMatchObject({ ok: false, fieldErrors: { reference: expect.any(Array) } });
    // The database refuses it too.
    await expect(db.update(schema.platformPayment).set({ status: "confirmed" }).where(eq(schema.platformPayment.token, b))).rejects.toThrow();
  });

  it("lets a rejected payer enter the number again, and closes a cancelled link", async () => {
    const r = await admin.requestPayment({ payerType: "customer", payerName: "Ravi Sharma", description: "Consultation", amount: "1,500" });
    if (!r.ok) throw new Error(r.message);
    const token = r.data.url.split("/pay/")[1]!;
    const { id, amount } = await byToken(token);
    expect(amount).toBe(1_500_00);
    await open.submitPaymentReference(token, { method: "bank", reference: "HDFCN52026122299" });
    expect(await admin.cancelPaymentAction(id)).toMatchObject({ ok: false }); // money may be on its way
    expect(await admin.rejectPaymentAction(id, { note: "" })).toMatchObject({ ok: false });
    expect((await admin.rejectPaymentAction(id, { note: "No such transfer." })).ok).toBe(true);
    expect(await q.getPayPage(token)).toMatchObject({ status: "rejected", reviewNote: "No such transfer.", payTo: { upiId: "carvolf@hdfcbank" } });
    expect((await admin.cancelPaymentAction(id)).ok).toBe(true);
    expect(await open.submitPaymentReference(token, { method: "upi", reference: utr() })).toMatchObject({ ok: false });
  });

  it("still takes the reference of someone who paid before the account was cleared", async () => {
    const token = await buy();
    await admin.saveReceivingAccount({ payeeName: "", upiId: "", bankName: "", accountNumber: "", ifsc: "" });
    expect((await open.submitPaymentReference(token, { method: "upi", reference: utr() })).ok).toBe(true);
    expect(await byToken(token)).toMatchObject({ status: "submitted", paidTo: null });
  });

  it("starts a full paid period on approval only when this plan's payment is confirmed, even on trial", async () => {
    const { approveChangeRequestAction } = await import("@bms-carvolf/core/features/platform/approvals/actions");
    const trialEnds = new Date(Date.now() + 5 * 864e5);
    const [pro, business] = plans as [(typeof plans)[0], (typeof plans)[0]];
    for (const c of [
      { paidFor: { planId: business.id, cycle: "monthly" }, status: "confirmed", expected: "active" },
      { paidFor: { planId: business.id, cycle: "monthly" }, status: "submitted", expected: "trialing" },
      { paidFor: { planId: pro.id, cycle: "monthly" }, status: "confirmed", expected: "trialing" },
      { paidFor: null, status: null, expected: "trialing" },
    ] as const) {
      await db.delete(schema.garageSubscription).where(eq(schema.garageSubscription.garageId, garageId));
      await db.insert(schema.garageSubscription).values({ garageId, planId: pro.id, cycle: "yearly", status: "trialing", trialEndsAt: trialEnds, currentPeriodStart: new Date(), currentPeriodEnd: trialEnds });
      const [req] = await db
        .insert(schema.garageChangeRequest)
        .values({ garageId, entityType: "subscription", entityId: garageId, field: "plan", currentValue: { planId: pro.id, cycle: "yearly" }, requestedValue: { planId: business.id, planName: business.name, cycle: "monthly" } })
        .returning();
      if (c.paidFor) {
        const code = `T${utr()}`;
        await db.insert(schema.platformPayment).values({ code, token: `${code}-token`, purpose: "plan", payerType: "garage", garageId, payerName: "Garage", description: "Plan", amount: 100, status: c.status, method: "upi", reference: utr(), details: { requestId: req!.id, planName: "", ...c.paidFor } });
      }
      const card = (await approvals.listApprovals("pending", 1, 50)).rows.find((r) => r.id === req!.id)!;
      expect(card.warnings.some((w) => w.includes("isn't confirmed yet"))).toBe(c.status === "submitted");
      expect(await approveChangeRequestAction(req!.id, { note: "", acknowledgeStale: false })).toMatchObject({ ok: true });
      const [live] = await db.select().from(schema.garageSubscription).where(and(eq(schema.garageSubscription.garageId, garageId), inArray(schema.garageSubscription.status, ["trialing", "active"])));
      expect(live).toMatchObject({ planId: business.id, status: c.expected });
      const days = (live!.currentPeriodEnd.getTime() - Date.now()) / 864e5;
      if (c.expected === "active") expect(days).toBeGreaterThan(27);
      else expect(days).toBeLessThan(6);
    }
  });

  it("charges a plan request at the server's price and warns when the request changes after payment", async () => {
    const [pro, business, enterprise] = plans as [(typeof plans)[0], (typeof plans)[0], (typeof plans)[0]];
    const ask = (p: { id: string; name: string }, cycle: "monthly" | "yearly") => ({ planId: p.id, planName: p.name, cycle });
    const [req] = await db
      .insert(schema.garageChangeRequest)
      .values({ garageId, entityType: "subscription", entityId: garageId, field: "plan", requestedValue: ask(enterprise, "yearly") })
      .returning();
    const request = (value: object) => db.update(schema.garageChangeRequest).set({ requestedValue: value }).where(eq(schema.garageChangeRequest.id, req!.id));
    const card = async () => (await approvals.listApprovals("pending", 1, 50)).rows.find((r) => r.id === req!.id)!;

    expect(await owner.payForPlanRequest()).toMatchObject({ ok: false }); // contact sales: no price
    await request(ask(pro, "yearly"));
    const first = await owner.payForPlanRequest();
    const again = await owner.payForPlanRequest();
    if (!first.ok || !again.ok) throw new Error("no payment");
    expect(again.data.token).toBe(first.data.token);
    expect((await byToken(first.data.token)).amount).toBe(2_490_00 * 12);

    await request(ask(business, "monthly"));
    const second = await owner.payForPlanRequest();
    if (!second.ok) throw new Error(second.message);
    expect((await byToken(first.data.token)).status).toBe("cancelled");
    expect((await byToken(second.data.token)).amount).toBe(5_999_00);
    expect((await card()).payment).toMatch(/No payment/);

    await open.submitPaymentReference(second.data.token, { method: "upi", reference: utr() });
    expect((await admin.confirmPaymentAction((await byToken(second.data.token)).id)).ok).toBe(true);
    expect(await card()).toMatchObject({ payment: expect.stringMatching(/₹5,999.*confirmed/), warnings: [] });
    expect(await owner.payForPlanRequest()).toMatchObject({ ok: false });
    // Confirming money doesn't approve anything.
    expect((await db.select().from(schema.garageChangeRequest).where(eq(schema.garageChangeRequest.id, req!.id)))[0]!.status).toBe("pending");

    await request(ask(business, "yearly"));
    expect((await card()).warnings.join()).toMatch(/different plan or billing cycle/);
  });
});
