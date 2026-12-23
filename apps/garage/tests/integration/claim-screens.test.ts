import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import type { ClaimDetailsInput, NewClaimFormInput } from "@bms-carvolf/core/features/claims/schemas";
import { createEstimate, sendEstimate } from "@bms-carvolf/core/features/estimates/service";
import { checkInVehicle } from "@bms-carvolf/core/features/jobs/service";
import { roleTemplate } from "@bms-carvolf/config/role-templates";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const check = async (module: string, right = "view") => {
    const c = session.ctx as { access: { permissions: Record<string, string[]> } };
    if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
    return c;
  };
  return { ForbiddenError, requireModule: check, assertCan: check };
});
vi.mock("@bms-carvolf/core/server/email/later", () => ({ emailAfterResponse: () => {} }));

const url = process.env.TEST_DATABASE_URL;

/* Insurance Claims as the screens use them: who may do what, what the list and pages say, and who gets the role. */
describe.skipIf(!url)("claim screens (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const userId = `cls-${stamp}`;
  const params = { page: 1, size: 25 };
  const garages: string[] = [];
  const insurers: string[] = [];
  let mainId = "";
  let shopId = "";
  let base: { garage: { id: string }; branches: { id: string }[] };
  let stranger: typeof base;
  let insurerId = "";
  let otherInsurer = "";
  let seq = 0;

  let actions: typeof import("@bms-carvolf/core/features/claims/actions");
  let queries: typeof import("@bms-carvolf/core/features/claims/queries");

  const FULL = ["view", "create", "edit", "delete", "export"];
  const as = (claims: string[], over: object = {}, more: Record<string, string[]> = { vehicles: ["view", "edit"] }) =>
    (session.ctx = { ...base, access: { modules: ["claims", "estimates", "job_sheets", "vehicles"], permissions: { claims, ...more } }, ...over });
  const me = () => session.ctx as Parameters<typeof queries.claimStart>[0];

  const car = async (over: object = {}, garageId = base.garage.id) => {
    const n = ++seq;
    const [c] = await db.insert(schema.customer).values({ garageId, code: `CU-${n}`, name: `Ravi ${n}`, phone: `+91982901${1000 + n}` }).returning({ id: schema.customer.id });
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Maruti", model: "Swift", registrationNo: `RJ14-CS-${1000 + n}`, registrationKey: `RJ14CS${1000 + n}`, qrToken: `cls-${stamp}-${n}`, ...over })
      .returning({ id: schema.vehicle.id });
    return { customerId: c!.id, vehicleId: v!.id };
  };
  const details = (over: Partial<ClaimDetailsInput> = {}): ClaimDetailsInput => ({ insurerId, tpaId: "", kind: "cashless", policyNo: `POL-${++seq}`, insurerClaimNo: "", accidentOn: "2026-12-01", excess: "1,000", ...over });
  const form = async (over: Partial<NewClaimFormInput> = {}): Promise<NewClaimFormInput> => ({ vehicleId: (await car()).vehicleId, odometerIn: "45,210", source: "walk_in", complaint: "Rear bumper cracked", advisorStaffId: "", ...details(), ...over });
  const open = async (over: Partial<NewClaimFormInput> = {}) => {
    const r = await actions.newClaimAction(await form(over));
    if (!r.ok || !("id" in r.data)) throw new Error(JSON.stringify(r));
    return r.data.id;
  };
  const bodyJob = async (branchId = mainId, productKey: "body_shop" | "garage" = "body_shop") => {
    const v = await car();
    const visit = { ...v, branchId, source: "walk_in" as const, complaint: "Dent", odometerIn: 10, productKey };
    return { ...v, ...(await db.transaction((tx) => checkInVehicle(tx, me(), visit))) };
  };
  const estimateFor = (jobId: string) =>
    db.transaction((tx) => createEstimate(tx, me(), jobId, { lines: [{ kind: "labour", description: "Bumper repair", quantity: "1", unitPrice: 5000_00, discount: 0, taxRate: 1800 } as never], discountMode: "amount", discountValue: "", withGst: true, notes: null }));

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/claims/actions");
    queries = await import("@bms-carvolf/core/features/claims/queries");
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const make = async (code: string) => {
      const [g] = await db.insert(schema.garage).values({ code: `${code}${stamp}`, name: "Body Works", status: "active" }).returning({ id: schema.garage.id });
      garages.push(g!.id);
      const branches = await db.insert(schema.branch).values([{ garageId: g!.id, code: "MAIN", name: "Main", isPrimary: true }, { garageId: g!.id, code: "SHOP", name: "Shop" }]).returning({ id: schema.branch.id });
      const [r] = await db.insert(schema.role).values({ garageId: g!.id, key: "technician", name: "Technician", isSystem: true, permissions: {} }).returning({ id: schema.role.id });
      const [s] = await db.insert(schema.staff).values({ garageId: g!.id, employeeCode: `E-${code}`, name: "Advisor", roleId: r!.id, phone: "+919829099999" } as never).returning({ id: schema.staff.id });
      return {
        user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
        garage: { id: g!.id, name: "Body Works", code: `${code}${stamp}`, status: "active" },
        staff: { id: s!.id, name: "Advisor", roleKey: "insurance_coordinator", roleName: "Insurance Coordinator" },
        branch: { id: branches[0]!.id, name: "Main", code: "MAIN" },
        branches: branches.map((b, i) => ({ id: b.id, name: i ? "Shop" : "Main", code: i ? "SHOP" : "MAIN", isPrimary: !i, products: ["garage", "body_shop"] })),
      } as unknown as typeof base;
    };
    base = await make("CA");
    stranger = await make("CB");
    [mainId, shopId] = base.branches.map((b) => b.id) as [string, string];
    const rows = await db.insert(schema.insurer).values([{ name: `Lombard${stamp} General` }, { name: `Digit${stamp}` }, { name: `Medi${stamp}`, kind: "tpa" }]).returning({ id: schema.insurer.id });
    insurers.push(...rows.map((r) => r.id));
    [insurerId, otherInsurer] = insurers as [string, string];
  });
  beforeEach(() => {
    as(FULL);
  });
  afterAll(async () => {
    for (const g of garages) {
      for (const t of [schema.invoice, schema.job, schema.vehicle, schema.customer] as const) await db.delete(t).where(eq(t.garageId, g));
      await db.delete(schema.garage).where(eq(schema.garage.id, g));
    }
    for (const id of insurers) await db.delete(schema.insurer).where(eq(schema.insurer.id, id));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("asks for the right each step needs", async () => {
    const no = { ok: false, message: expect.stringMatching(/permission/) };
    const id = await open();
    const { id: jobId, vehicleId } = await bodyJob();
    as(["view"]);
    expect(await actions.newClaimAction(await form())).toMatchObject(no);
    expect(await actions.addClaimAction(jobId, details())).toMatchObject(no);
    expect(await actions.claimStartAction(vehicleId)).toMatchObject(no);
    as(["view", "create"]);
    expect(await actions.addClaimAction(jobId, details())).toMatchObject({ ok: true });
    expect(await actions.updateClaimAction(id, details())).toMatchObject(no);
    expect(await actions.saveSurveyAction(id, { surveyorName: "S. Rao" })).toMatchObject(no);
    expect(await actions.moveClaimAction(id, "survey_pending")).toMatchObject(no);
    as(["view", "create", "edit"]);
    expect(await actions.moveClaimAction(id, "survey_pending")).toMatchObject({ ok: true, message: expect.stringMatching(/Survey Pending/) });
    expect(await actions.removeClaimAction(id, "Customer pays")).toMatchObject(no);
    as([]);
    await expect(queries.listClaims(params)).rejects.toThrow(/permission/);
    await expect(queries.getClaim(id)).rejects.toThrow(/permission/);
    expect(await queries.jobClaim(me(), jobId)).toBeNull();
  });

  it("goes from New Claim to Estimate Sent, and off the job again", async () => {
    const id = await open({ kind: "reimbursement", insurerClaimNo: "77/26" });
    const at = async () => (await queries.getClaim(id))!;
    let c = await at();
    expect(c).toMatchObject({ claim: { status: "intimated", kind: "reimbursement", excess: 1000_00 }, estimate: null, jobCard: null, billed: false, decided: false, locked: null, openedBy: "Advisor", job: { stage: "estimate", odometerIn: 45210 } });
    expect(await actions.moveClaimAction(id, "survey_pending")).toMatchObject({ ok: true });
    expect(await actions.moveClaimAction(id, "estimate_sent")).toMatchObject({ ok: false, message: expect.stringMatching(/Make the estimate/) });
    await estimateFor(c.job.id);
    expect((await at()).estimate).toMatchObject({ hasLines: true });
    expect(await actions.moveClaimAction(id, "estimate_sent")).toMatchObject({ ok: true });
    expect(await actions.moveClaimAction(id, "approved" as never)).toMatchObject({ ok: false }); // a decision comes with its amounts
    expect(await actions.moveClaimAction(id, "intimated")).toMatchObject({ ok: true });
    c = await at();
    expect(c.timeline.map((e) => e.message)).toContain(`${c.claim.number}: Estimate Sent`);
    expect(await actions.removeClaimAction(id, "  ")).toMatchObject({ ok: false, message: "Enter why the claim is removed." });
    expect(await actions.removeClaimAction(id, "Customer will pay")).toMatchObject({ ok: true, data: { jobId: c.job.id } });
    expect(await queries.getClaim(id)).toBeNull();
    expect(await queries.jobClaim(me(), c.job.id)).toEqual({ claim: null, canAdd: true });
  });

  it("saves the survey and the details apart, so neither undoes the other", async () => {
    const id = await open({ insurerClaimNo: "11", tpaId: insurers[2] });
    expect(await actions.saveSurveyAction(id, { surveyorName: "S. Rao", surveyorPhone: "98111 00000", surveyOn: "2026-12-05", surveyNotes: "Replace bumper" })).toMatchObject({ ok: true });
    expect((await queries.getClaim(id))!).toMatchObject({ claim: { surveyorPhone: "+919811100000", insurerClaimNo: "11", excess: 1000_00 }, tpaName: `Medi${stamp}` });
    expect(await actions.updateClaimAction(id, details({ policyNo: "NEW-1" }))).toMatchObject({ ok: true });
    // Blank clears; the survey stays.
    expect((await queries.getClaim(id))!.claim).toMatchObject({ policyNo: "NEW-1", insurerClaimNo: null, tpaId: null, surveyorName: "S. Rao", surveyOn: "2026-12-05" });
    expect(await actions.saveSurveyAction(id, { surveyorName: "", surveyorPhone: "", surveyOn: "", surveyNotes: "" })).toMatchObject({ ok: true });
    expect((await queries.getClaim(id))!.claim).toMatchObject({ surveyorName: null, surveyOn: null, policyNo: "NEW-1" });
    expect(await actions.saveSurveyAction(id, { surveyOn: "2026-11-01" })).toMatchObject({ ok: false, message: expect.stringMatching(/before the accident/) });
  });

  it("points at the field that is wrong, and opens nothing", async () => {
    const before = await db.$count(schema.job, eq(schema.job.garageId, base.garage.id));
    const bad = await actions.newClaimAction({ ...(await form()), complaint: " ", odometerIn: "x", insurerId: "", policyNo: "", accidentOn: "2099-01-01", excess: "abc" });
    expect(Object.keys((bad as { fieldErrors: object }).fieldErrors).sort()).toEqual(["accidentOn", "complaint", "excess", "insurerId", "odometerIn", "policyNo"]);
    expect(await actions.updateClaimAction("nope", details())).toMatchObject({ ok: false });
    // A vehicle of another garage.
    const theirs = await car({}, stranger.garage.id);
    expect(await actions.newClaimAction(await form({ vehicleId: theirs.vehicleId }))).toMatchObject({ ok: false, fieldErrors: { vehicleId: [expect.any(String)] } });
    expect(await db.$count(schema.job, eq(schema.job.garageId, base.garage.id))).toBe(before);
  });

  it("records who brought the car, and changes its owner only with the Vehicles right", async () => {
    const v = await car();
    const buyer = (await car()).customerId;
    const sold = await form({ vehicleId: v.vehicleId, party: "new_owner", partyCustomerId: buyer, expectedOwnerId: v.customerId });
    as(FULL, {}, {});
    expect(await actions.newClaimAction(sold)).toMatchObject({ ok: false, message: expect.stringMatching(/can't change a vehicle's owner/) });
    as(FULL);
    expect(await actions.newClaimAction({ ...sold, expectedOwnerId: buyer })).toMatchObject({ ok: false, message: expect.stringMatching(/owner was changed/) });
    const r = await actions.newClaimAction(sold);
    expect(r).toMatchObject({ ok: true });
    const [now] = await db.select().from(schema.vehicle).where(eq(schema.vehicle.id, v.vehicleId));
    expect(now!.customerId).toBe(buyer);
    const id = await open({ party: "brought_by", broughtByName: "Suresh", broughtByPhone: "9829011111", broughtByRelation: "driver" });
    expect((await queries.getClaim(id))!.job.broughtBy).toMatchObject({ name: "Suresh", relation: "driver" });
  });

  it("fills in the vehicle's policy, and offers the open body job instead of a second visit", async () => {
    const v = await car({ insuranceProvider: `lombard${stamp}`, insurancePolicyNo: "OD-9" });
    expect(await queries.claimStart(me(), v.vehicleId)).toEqual({ policyNo: "OD-9", insurerId, addTo: null });
    const job = await bodyJob();
    expect((await queries.claimStart(me(), job.vehicleId)).addTo).toEqual({ jobId: job.id, jobNumber: job.jobNumber });
    expect(await actions.newClaimAction(await form({ vehicleId: job.vehicleId }))).toMatchObject({ ok: true, data: { openJob: { jobNumber: job.jobNumber } } });
    expect(await actions.addClaimAction(job.id, details())).toMatchObject({ ok: true });
    expect((await queries.claimStart(me(), job.vehicleId)).addTo).toBeNull();
    expect(await queries.claimStart({ ...stranger, access: me().access } as never, v.vehicleId)).toMatchObject({ policyNo: "", addTo: null });
  });

  it("records the decision for those with the edit right, and shows its amounts only with claim rights", async () => {
    const id = await open();
    const jobId = (await queries.getClaim(id))!.job.id;
    const e = await estimateFor(jobId);
    expect((await queries.getClaim(id))!).toMatchObject({ canDecide: false, waitsFor: expect.stringMatching(/marked Estimate Sent/) });
    await actions.moveClaimAction(id, "estimate_sent");
    expect((await queries.getClaim(id))!).toMatchObject({ canDecide: false, waitsFor: expect.stringMatching(/Send the estimate/) });
    await db.transaction((tx) => sendEstimate(tx, me(), e.id));
    const c = (await queries.getClaim(id))!;
    expect(c).toMatchObject({ canDecide: true, waitsFor: null, decided: false });
    const input = (approved: string) => ({ estimateId: e.id, lines: [{ lineRef: c.lines[0]!.lineRef!, approved, note: "Depreciation" }] });
    as(["view", "create", "delete", "export"]);
    expect(await actions.recordDecisionAction(id, input("0"))).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    expect(await actions.reinspectClaimAction(id)).toMatchObject({ ok: false, message: expect.stringMatching(/permission/) });
    as(["view", "edit"]);
    expect(await actions.recordDecisionAction(id, input(""))).toMatchObject({ ok: false, fieldErrors: { "lines.0.approved": [expect.any(String)] } });
    expect(await actions.recordDecisionAction(id, input("5,000.01"))).toMatchObject({ ok: false, message: expect.stringMatching(/can't approve more/) });
    as(FULL, stranger);
    expect(await actions.recordDecisionAction(id, input("0"))).toMatchObject({ ok: false });
    as(["view", "edit"], { branches: base.branches.slice(1) });
    expect(await actions.recordDecisionAction(id, input("0"))).toMatchObject({ ok: false });
    as(["view", "edit"]);
    expect(await actions.recordDecisionAction(id, input("2,500"))).toMatchObject({ ok: true, message: expect.stringMatching(/Partly Approved/) });
    expect((await queries.getClaim(id))!).toMatchObject({ decided: true, decidedByName: "Advisor", totals: { approved: 2500_00, notApproved: 2500_00, waiting: [] }, decidedLines: [{ note: "Depreciation" }] });
    expect(await queries.jobClaim(me(), jobId)).toMatchObject({ claim: { decidedLines: [{ approved: 2500_00 }] } });
    as([]);
    expect(await queries.jobClaim(me(), jobId)).toBeNull();
  });

  it("says why a job can't have a claim", async () => {
    const problem = async (jobId: string, ctx = me()) => (await queries.claimableJob(ctx, jobId))?.problem;
    const { id } = await bodyJob();
    expect(await problem(id)).toBeNull();
    expect(await problem((await bodyJob(mainId, "garage")).id)).toMatch(/isn't a Body Shop job/);
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, id));
    const [inv] = await db.insert(schema.invoice).values({ garageId: j!.garageId, branchId: j!.branchId, customerId: j!.customerId, jobId: id, customerName: "Ravi", status: "draft" }).returning({ id: schema.invoice.id });
    expect(await problem(id)).toMatch(/already has an invoice/);
    expect(await queries.jobClaim(me(), id)).toBeNull();
    await db.delete(schema.invoice).where(eq(schema.invoice.id, inv!.id));
    await db.update(schema.job).set({ stage: "delivered" }).where(eq(schema.job.id, id));
    expect(await problem(id)).toMatch(/closed/);
    expect(await queries.claimableJob({ ...stranger, access: me().access } as never, id)).toBeNull();
    expect(await queries.claimableJob(me(), "nope")).toBeNull();
  });

  it("lists claims by search and filters, only at the person's branches and garage", async () => {
    const mine = await open({ insurerId: otherInsurer, policyNo: "FIND_ME", kind: "reimbursement" });
    const decoy = await open({ insurerId: otherInsurer, policyNo: "FINDXME" });
    const there = await bodyJob(shopId);
    const added = await actions.addClaimAction(there.id, details({ insurerId: otherInsurer }));
    const shop = added.ok ? added.data.id : "";
    const ids = async (f: Parameters<typeof queries.listClaims>[1] = {}, q?: string) => (await queries.listClaims({ ...params, q }, { insurer: otherInsurer, ...f })).rows.map((r) => r.id).sort();
    expect(await ids()).toEqual([mine, decoy, shop].sort());
    expect(await ids({ kind: "reimbursement" })).toEqual([mine]);
    expect(await ids({}, "find_me")).toEqual([mine]); // "_" is a character, not a wildcard
    expect(await ids({}, there.jobNumber)).toEqual([shop]);
    const c = (await queries.getClaim(mine))!;
    expect(await ids({}, c.job.vehicle.registrationNo.replace(/-/g, " ").toLowerCase())).toEqual([mine]);
    await actions.moveClaimAction(mine, "survey_pending");
    expect(await ids({ status: "survey_pending" })).toEqual([mine]);
    expect((await queries.claimInsurerOptions()).map((o) => o.value)).toContain(otherInsurer);

    as(FULL, { branches: base.branches.slice(0, 1) });
    expect(await ids()).toEqual([mine, decoy].sort());
    expect(await queries.getClaim(shop)).toBeNull();
    expect(await queries.jobClaim(me(), there.id)).toBeNull();
    expect(await actions.moveClaimAction(shop, "survey_pending")).toMatchObject({ ok: false, message: expect.stringMatching(/no longer exists/) });

    as(FULL, stranger);
    expect(await ids()).toEqual([]);
    expect(await queries.claimInsurerOptions()).toEqual([]);
    expect(await queries.getClaim(mine)).toBeNull();
    for (const r of [await actions.moveClaimAction(mine, "intimated"), await actions.updateClaimAction(mine, details()), await actions.saveSurveyAction(mine, {}), await actions.removeClaimAction(mine, "Mistake"), await actions.addClaimAction(there.id, details())]) expect(r).toMatchObject({ ok: false });
  });

  it("shows a claim that can't change as locked: closed job, or a branch without Body Shop", async () => {
    const id = await open();
    as(FULL, { branches: base.branches.map((b) => ({ ...b, products: ["garage"] })) });
    expect((await queries.getClaim(id))!.locked).toMatch(/doesn't do Body Shop/);
    as(FULL);
    const jobId = (await queries.getClaim(id))!.job.id;
    await db.update(schema.job).set({ stage: "cancelled" }).where(eq(schema.job.id, jobId));
    expect((await queries.getClaim(id))!.locked).toMatch(/is closed/);
  });

  it("keeps a retired insurer in the edit form of a claim that has it", async () => {
    await db.update(schema.insurer).set({ isActive: false }).where(eq(schema.insurer.id, otherInsurer));
    const has = async (c?: { insurerId: string; tpaId: null }) => (await queries.claimFormOptions(c)).insurers.some((o) => o.value === otherInsurer);
    expect([await has(), await has({ insurerId: otherInsurer, tpaId: null })]).toEqual([false, true]);
    await db.update(schema.insurer).set({ isActive: true }).where(eq(schema.insurer.id, otherInsurer));
  });

  it("downloads the list, for those with the export right", async () => {
    await open({ insurerId: otherInsurer, policyNo: "=CMD" });
    const { GET } = await import("@/app/(garage)/claims/export/route");
    const get = (q: string) => GET(new Request(`http://localhost/claims/export?${q}`));
    const csv = await (await get(`insurer=${otherInsurer}&type=cashless`)).text();
    expect(csv).toContain("Insurer's Claim No.");
    expect(csv).toContain("1000.00");
    expect(csv).not.toContain("Reimbursement");
    expect(csv).not.toMatch(/(^|,)"?=CMD/m); // a spreadsheet must not run it
    as(["view"]);
    expect((await get("")).status).toBe(403);
  });

  class Undo extends Error {}
  const undone = (work: Parameters<typeof db.transaction>[0]) =>
    db
      .transaction(async (tx) => {
        await work(tx);
        throw new Undo();
      })
      .catch((err: unknown) => {
        if (!(err instanceof Undo)) throw err;
      });

  it("gives existing garages the module with Estimates and Inventory, the rights to Garage Admins, and nobody a new role", async () => {
    const steps = readFileSync(path.resolve(__dirname, "../../../../packages/database/drizzle/0067_claims_module.sql"), "utf8").split("--> statement-breakpoint");
    await undone(async (tx) => {
      const garageId = base.garage.id;
      const plans = await tx.insert(schema.plan).values([1, 2, 3].map((n) => ({ code: `cls-${stamp}-${n}`, name: `Plan ${n}` })) as never).returning({ id: schema.plan.id });
      await tx.insert(schema.planModule).values([
        { planId: plans[0]!.id, moduleKey: "inventory" },
        { planId: plans[0]!.id, moduleKey: "estimates" },
        { planId: plans[1]!.id, moduleKey: "estimates" },
        { planId: plans[2]!.id, moduleKey: "inventory" },
      ]);
      const role = (key: string, isSystem: boolean, permissions = {}) => ({ garageId, key, name: key, isSystem, permissions });
      await tx.insert(schema.role).values([role("garage_admin", true, { estimates: ["view"] }), role("manager", true, { estimates: ["view"] }), role("custom", false)]);
      for (let twice = 0; twice < 2; twice++) for (const s of steps) await tx.execute(sql.raw(s));
      const mods = await tx.select().from(schema.planModule).where(and(inArray(schema.planModule.planId, plans.map((p) => p.id)), eq(schema.planModule.moduleKey, "claims")));
      expect(mods.map((m) => m.planId)).toEqual([plans[0]!.id]);
      const roles = Object.fromEntries((await tx.select().from(schema.role).where(eq(schema.role.garageId, garageId))).map((r) => [r.key, r.permissions]));
      expect(roles).toEqual({ garage_admin: { estimates: ["view"], claims: roleTemplate("garage_admin")!.permissions.claims }, manager: { estimates: ["view"] }, custom: {}, technician: {} });
    });
  });

  it("adds the Insurance Coordinator role when Body Shop is switched on, once, and leaves one the garage changed", async () => {
    const { setProductLine } = await import("@bms-carvolf/core/features/platform/products/service");
    const admin = { user: { id: userId, name: "CarVolf", email: `${userId}@example.test` }, platform: { role: "super_admin" } } as never;
    const garageId = stranger.garage.id;
    const flip = (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], productKey: "body_shop" | "inventory") => setProductLine(tx, admin, { garageId, productKey, enabled: true, reason: "Pilot" }, true);
    const coordinator = (tx: Pick<Db, "select">) => tx.select().from(schema.role).where(and(eq(schema.role.garageId, garageId), eq(schema.role.key, "insurance_coordinator")));
    await undone(async (tx) => {
      await tx.insert(schema.garageProduct).values({ garageId, productKey: "garage" });
      await flip(tx, "inventory");
      expect(await coordinator(tx)).toEqual([]);
      await flip(tx, "body_shop");
      expect(await coordinator(tx)).toMatchObject([{ name: "Insurance Coordinator", isSystem: true, permissions: { claims: ["view", "create", "edit"], estimates: ["view", "edit"], invoices: ["view"] } }]);
    });
    await undone(async (tx) => {
      await tx.insert(schema.role).values({ garageId, key: "insurance_coordinator", name: "Claims Desk", isSystem: true, permissions: { claims: ["view"] } });
      await flip(tx, "body_shop");
      expect(await coordinator(tx)).toMatchObject([{ name: "Claims Desk", permissions: { claims: ["view"] } }]);
    });
  });
});
