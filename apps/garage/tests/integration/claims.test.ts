import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import { addClaim, moveClaim, removeClaim, startClaim, updateClaim, type ClaimDetails } from "@bms-carvolf/core/features/claims/service";
import { createEstimate } from "@bms-carvolf/core/features/estimates/service";
import { checkInVehicle, returnWithoutRepair, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";

const url = process.env.TEST_DATABASE_URL;

/* A claim from New Claim to Estimate Sent, with Check-In, Inspections and QC never switched on. */
describe.skipIf(!url)("insurance claims (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `clm-${stamp}`;
  const garages: string[] = [];
  let insurerId = "";
  let otherInsurer = "";
  let tpaId = "";
  let ctx: ServiceActor & { branches: { id: string }[] };
  let stranger: typeof ctx;
  let seq = 0;

  const details = (over: Partial<ClaimDetails> = {}): ClaimDetails => ({ insurerId, kind: "cashless", policyNo: "POL-1", accidentOn: "2026-12-01", excess: 1000_00, ...over });
  const car = async (who = ctx) => {
    const garageId = who.garage.id;
    const n = ++seq;
    const [c] = await db.insert(schema.customer).values({ garageId, code: `CU-${n}`, name: `Ravi ${n}`, phone: `+91982900${1000 + n}` }).returning({ id: schema.customer.id });
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: `RJ14CL${n}`, registrationKey: `RJ14CL${stamp}${n}`, qrToken: `clm-${stamp}-${n}` }).returning({ id: schema.vehicle.id });
    return { customerId: c!.id, vehicleId: v!.id, branchId: who.branches[0]!.id, source: "walk_in" as const, complaint: "Front bumper damaged", odometerIn: 100 };
  };
  const start = async (over: Partial<ClaimDetails> = {}, who = ctx) => {
    const visit = await car(who);
    return db.transaction((tx) => startClaim(tx, who, { visit, claim: details(over) }));
  };
  const bodyJob = async (productKey: "body_shop" | "garage" = "body_shop") => {
    const visit = await car();
    return (await db.transaction((tx) => checkInVehicle(tx, ctx, { ...visit, productKey }))).id;
  };
  const get = async (id: string) => (await db.select().from(schema.insuranceClaim).where(eq(schema.insuranceClaim.id, id)))[0];
  const move = (id: string, to: Parameters<typeof moveClaim>[3], who = ctx) => db.transaction((tx) => moveClaim(tx, who, id, to));
  const update = (id: string, over: Partial<ClaimDetails>, who = ctx) => db.transaction((tx) => updateClaim(tx, who, id, details(over)));
  const bill = (jobId: string, status: "draft" | "issued" | "void") =>
    db.transaction(async (tx) => {
      const [j] = await tx.select().from(schema.job).where(eq(schema.job.id, jobId));
      const [inv] = await tx.insert(schema.invoice).values({ garageId: j!.garageId, branchId: j!.branchId, customerId: j!.customerId, jobId, customerName: "Ravi", status }).returning({ id: schema.invoice.id });
      return inv!.id;
    });

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const make = async (code: string) => {
      const [g] = await db.insert(schema.garage).values({ code: `${code}${stamp}`, name: "Body Works", status: "active" }).returning({ id: schema.garage.id });
      garages.push(g!.id);
      const [b] = await db.insert(schema.branch).values({ garageId: g!.id, code: "MAIN", name: "Main", isPrimary: true }).returning({ id: schema.branch.id });
      const [r] = await db.insert(schema.role).values({ garageId: g!.id, key: "garage_admin", name: "Garage Admin", isSystem: true, permissions: {} }).returning({ id: schema.role.id });
      const [s] = await db.insert(schema.staff).values({ garageId: g!.id, employeeCode: `E-${code}`, name: "Advisor", roleId: r!.id, phone: "+919829099999" } as never).returning({ id: schema.staff.id });
      return {
        user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
        garage: { id: g!.id, name: "Body Works", code: `${code}${stamp}`, status: "active" },
        staff: { id: s!.id, name: "Advisor", roleKey: "garage_admin", roleName: "Garage Admin" },
        branches: [{ id: b!.id, name: "Main", code: "MAIN", isPrimary: true, products: ["garage", "body_shop"] }],
      } as unknown as typeof ctx;
    };
    ctx = await make("CL");
    stranger = await make("CX");
    const rows = await db.insert(schema.insurer).values([{ name: `A ${stamp}` }, { name: `B ${stamp}` }, { name: `T ${stamp}`, kind: "tpa" }]).returning({ id: schema.insurer.id });
    [insurerId, otherInsurer, tpaId] = rows.map((r) => r.id) as [string, string, string];
  });
  afterAll(async () => {
    for (const g of garages) {
      for (const t of [schema.invoice, schema.job, schema.vehicle, schema.customer] as const) await db.delete(t).where(eq(t.garageId, g));
      await db.delete(schema.garage).where(eq(schema.garage.id, g));
    }
    for (const id of [insurerId, otherInsurer, tpaId]) await db.delete(schema.insurer).where(eq(schema.insurer.id, id));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("goes from New Claim to Estimate Sent, and each step is on the visit's timeline", async () => {
    const c = await start({ tpaId, insurerClaimNo: " 77/2026 " });
    expect(c.number).toMatch(/^CLM-\d{4}$/);
    expect(await get(c.id)).toMatchObject({ status: "intimated", kind: "cashless", tpaId, insurerClaimNo: "77/2026", excess: 1000_00 });
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, c.jobId));
    expect(j).toMatchObject({ stage: "estimate", productKey: "body_shop" });
    expect(await db.$count(schema.workOrder, eq(schema.workOrder.jobId, c.jobId))).toBe(0); // no repair has been opened
    await move(c.id, "survey_pending");
    await update(c.id, { tpaId, insurerClaimNo: "77/2026", surveyorName: "S. Rao", surveyorPhone: "+919811100000", surveyOn: "2026-12-05", surveyNotes: "Bumper, left lamp" });
    await expect(move(c.id, "estimate_sent")).rejects.toThrow(/Make the estimate/);
    await db.transaction((tx) => createEstimate(tx, ctx, c.jobId, { lines: [{ kind: "labour", description: "Bumper repair", quantity: "1", unitPrice: 5000_00, discount: 0, taxRate: 1800 } as never], discountMode: "amount", discountValue: "", withGst: true, notes: null }));
    await move(c.id, "estimate_sent");
    await expect(move(c.id, "estimate_sent")).rejects.toThrow(/already Estimate Sent/);
    await move(c.id, "survey_pending"); // the surveyor wants another look
    const events = (await db.select().from(schema.jobEvent).where(eq(schema.jobEvent.jobId, c.jobId)).orderBy(asc(schema.jobEvent.createdAt))).filter((e) => e.type.startsWith("claim")).map((e) => e.message);
    expect(events).toEqual([`Insurance claim ${c.number} opened`, `${c.number}: Survey Pending`, `Survey on ${c.number} by S. Rao`, `${c.number}: Estimate Sent`, `${c.number}: Survey Pending`]);
  });

  it("refuses details that can't be right, and leaves no visit behind", async () => {
    const before = await db.$count(schema.job, eq(schema.job.garageId, ctx.garage.id));
    await expect(start({ policyNo: " " })).rejects.toThrow(/policy number/);
    await expect(start({ accidentOn: "2099-01-01" })).rejects.toThrow(/future/);
    await expect(start({ surveyOn: "2026-11-30" })).rejects.toThrow(/before the accident/);
    await expect(start({ excess: -1 })).rejects.toThrow(/excess/);
    await expect(start({ insurerId: tpaId })).rejects.toThrow(/Choose the insurer/);
    await expect(start({ tpaId: insurerId })).rejects.toThrow(/Choose the TPA/);
    await expect(start({ insurerId: "00000000-0000-7000-8000-000000000009" })).rejects.toThrow(/Choose the insurer/);
    expect(await db.$count(schema.job, eq(schema.job.garageId, ctx.garage.id))).toBe(before);
    expect(todayIST() >= "2026-12-01").toBe(true);
  });

  it("keeps an insurer CarVolf has retired on claims that have it, and offers it to no others", async () => {
    const c = await start({ insurerId: otherInsurer });
    await db.update(schema.insurer).set({ isActive: false }).where(eq(schema.insurer.id, otherInsurer));
    await update(c.id, { insurerId: otherInsurer, policyNo: "POL-2" });
    expect(await get(c.id)).toMatchObject({ policyNo: "POL-2" });
    await expect(start({ insurerId: otherInsurer })).rejects.toThrow(/Choose the insurer/);
    await db.update(schema.insurer).set({ isActive: true }).where(eq(schema.insurer.id, otherInsurer));
  });

  it("joins a body job already here, once, and only before it is billed", async () => {
    const jobId = await bodyJob();
    const add = (id: string) => db.transaction((tx) => addClaim(tx, ctx, id, details()));
    const inv = await bill(jobId, "draft");
    await expect(add(jobId)).rejects.toThrow(/already has an invoice/);
    await db.update(schema.invoice).set({ status: "void" }).where(eq(schema.invoice.id, inv));
    const both = await Promise.allSettled([add(jobId), add(jobId)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/already has claim CLM-/);
    await expect(add(await bodyJob("garage"))).rejects.toThrow(/isn't a Body Shop job/);
  });

  it("fixes who pays once the job is billed, and stops with the job", async () => {
    const c = await start();
    await bill(c.jobId, "draft");
    await expect(update(c.id, { excess: 0 })).rejects.toThrow(/excess can't change/);
    await expect(update(c.id, { kind: "reimbursement" })).rejects.toThrow(/claim type/);
    await update(c.id, { insurerClaimNo: "88" }); // the rest still can
    await expect(db.transaction((tx) => removeClaim(tx, ctx, c.id, "Paying myself"))).rejects.toThrow(/its claim stays/);

    const gone = await start();
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, gone.jobId, { reason: "cost_too_high" }));
    await expect(move(gone.id, "survey_pending")).rejects.toThrow(/its claim can't change/);
    expect(await get(gone.id)).toBeDefined();
  });

  it("can be taken off with a reason until the insurer decides", async () => {
    const c = await start();
    await expect(db.transaction((tx) => removeClaim(tx, ctx, c.id, " "))).rejects.toThrow(/reason/);
    await db.transaction((tx) => removeClaim(tx, ctx, c.id, "Customer will pay"));
    expect(await get(c.id)).toBeUndefined();
    const d = await start();
    await db.update(schema.insuranceClaim).set({ status: "approved" }).where(eq(schema.insuranceClaim.id, d.id));
    await expect(db.transaction((tx) => removeClaim(tx, ctx, d.id, "Mistake"))).rejects.toThrow(/stays on record/);
    await expect(move(d.id, "intimated")).rejects.toThrow(/already decided/);
  });

  it("belongs to one garage, and to branches with Body Shop", async () => {
    const c = await start();
    for (const attempt of [() => move(c.id, "survey_pending", stranger), () => update(c.id, {}, stranger), () => db.transaction((tx) => removeClaim(tx, stranger, c.id, "x"))]) await expect(attempt()).rejects.toThrow(/no longer exists/);
    await expect(db.transaction((tx) => addClaim(tx, stranger, c.jobId, details()))).rejects.toThrow();
    const garageOnly = { ...ctx, branches: ctx.branches.map((b) => ({ ...b, products: ["garage"] })) } as typeof ctx;
    await expect(move(c.id, "survey_pending", garageOnly)).rejects.toThrow();
    await expect(start({}, garageOnly)).rejects.toThrow(/doesn't take Body Shop jobs/);
    expect((await get(c.id))!.status).toBe("intimated");
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, ctx.garage.id), eq(schema.activityLog.entityType, "insurance_claim"), eq(schema.activityLog.entityId, c.id)));
    expect(logs).toHaveLength(1);
  });
});
