import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { checkInVehicle, returnWithoutRepair, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { parseRwrFilters, rwrFilterQuery, type RwrFilters } from "@bms-carvolf/core/features/rwr/schemas";

const url = process.env.TEST_DATABASE_URL;

// Route handlers call assertCan; the test decides which rights the caller holds.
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

describe("rwr filters", () => {
  it("parses and round-trips the URL filters with defaults", () => {
    // Secondary tabs open on their first tab (Awaiting Handover).
    expect(parseRwrFilters({})).toEqual({ period: "all", tab: "awaiting", reason: undefined, q: undefined });
    const f = parseRwrFilters(new URLSearchParams("period=7&tab=awaiting&reason=cost_too_high&q=MH12"));
    expect(f).toEqual({ period: "7", tab: "awaiting", reason: "cost_too_high", q: "MH12" });
    expect(rwrFilterQuery(f)).toBe("period=7&reason=cost_too_high&q=MH12"); // the default tab stays out of the URL
    expect(rwrFilterQuery({ ...f, tab: "all" })).toBe("period=7&tab=all&reason=cost_too_high&q=MH12");
    expect(parseRwrFilters({ period: "365", tab: "x", reason: "nope" })).toMatchObject({ period: "all", tab: "awaiting", reason: undefined });
  });
});

describe.skipIf(!url)("rwr (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `rwr-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let otherBranchId = "";
  let customerId = "";
  let ctx: ServiceActor;
  let seq = 0;
  const cases: Record<string, { caseId: string; jobId: string; vehicleId: string }> = {};

  // Loaded after env is in place (they import the app's db module).
  let q: typeof import("@bms-carvolf/core/features/rwr/queries");
  let svc: typeof import("@bms-carvolf/core/features/rwr/service");

  async function addVehicle(reg: string) {
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: reg.replace(/\W/g, ""), qrToken: `qr-rwr-${stamp}-${reg}` })
      .returning();
    return v!.id;
  }

  /** An RWR visit raised `daysAgo` days back (India time), inserted directly. */
  async function rwrCase(name: string, o: { daysAgo: number; stage: (typeof schema.rwrCase.stage.enumValues)[number]; reason: (typeof schema.rwrCase.reason.enumValues)[number]; branch?: string; handedBack?: boolean; note?: string; customer?: string }) {
    const vehicleId = await addVehicle(`MH-12-RW-${stamp.slice(-4)}${++seq}`);
    let cust = customerId;
    if (o.customer) {
      const [c] = await db.insert(schema.customer).values({ garageId, code: `CU-9${seq}`, name: o.customer, phone: "+919812300000" }).returning();
      cust = c!.id;
      await db.update(schema.vehicle).set({ customerId: cust }).where(eq(schema.vehicle.id, vehicleId));
    }
    const at = sql`now() - (${o.daysAgo} * interval '1 day')`;
    const [j] = await db
      .insert(schema.job)
      .values({ garageId, branchId: o.branch ?? branchId, jobNumber: `FIX${stamp}_${String(seq).padStart(4, "0")}`, customerId: cust, vehicleId, stage: "rwr", complaint: "Noise from front", checkedInAt: at })
      .returning();
    const [c] = await db
      .insert(schema.rwrCase)
      .values({ garageId, jobId: j!.id, stage: o.stage, reason: o.reason, reasonNote: o.note ?? null, raisedBy: userId, createdAt: at, handedBackAt: o.handedBack ? at : null })
      .returning();
    cases[name] = { caseId: c!.id, jobId: j!.id, vehicleId };
    return cases[name]!;
  }

  const all = (period: RwrFilters["period"], extra: Partial<RwrFilters> = {}): RwrFilters => ({ period, tab: "all", ...extra });

  beforeAll(async () => {
    q = await import("@bms-carvolf/core/features/rwr/queries");
    svc = await import("@bms-carvolf/core/features/rwr/service");
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `RWT${stamp}`, name: "RWR Test Garage" }).returning();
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
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Advisor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };

    await rwrCase("costToday", { daysAgo: 0, stage: "estimate", reason: "cost_too_high" });
    await rwrCase("cost5", { daysAgo: 5, stage: "estimate", reason: "cost_too_high", handedBack: true });
    await rwrCase("elsewhere20", { daysAgo: 20, stage: "inspection", reason: "repair_elsewhere", customer: "=HYPERLINK(\"http://x\")", note: "+91 call back" });
    await rwrCase("parts60", { daysAgo: 60, stage: "service_order", reason: "parts_unavailable" });
    await rwrCase("diag200", { daysAgo: 200, stage: "check_in", reason: "diagnosis_only", handedBack: true });
    await rwrCase("otherBranch", { daysAgo: 1, stage: "delivery", reason: "time_too_long", branch: otherBranchId });
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("counts stats and breakdowns per period for the branch only", async () => {
    const s7 = await q.rwrStats(garageId, branchId, "7", db);
    expect(s7).toMatchObject({ total: 2, awaiting: 1, rejectedEstimates: 2, topReason: { reason: "cost_too_high", count: 2 } });
    expect(s7.byStage).toEqual([
      { stage: "check_in", count: 0 },
      { stage: "inspection", count: 0 },
      { stage: "estimate", count: 2 },
      { stage: "service_order", count: 0 },
      { stage: "delivery", count: 0 },
    ]);
    expect(s7.tabs()).toEqual({ awaiting: 1, handed_back: 1, all: 2 });

    const s30 = await q.rwrStats(garageId, branchId, "30", db);
    expect(s30.total).toBe(3);
    expect(s30.byReason).toEqual([
      { reason: "cost_too_high", count: 2 },
      { reason: "repair_elsewhere", count: 1 },
    ]);
    expect(s30.tabs("repair_elsewhere")).toEqual({ awaiting: 1, handed_back: 0, all: 1 });

    const s90 = await q.rwrStats(garageId, branchId, "90", db);
    expect(s90.total).toBe(4);
    expect(s90.byStage.find((s) => s.stage === "service_order")!.count).toBe(1);

    const sAll = await q.rwrStats(garageId, branchId, "all", db);
    expect(sAll).toMatchObject({ total: 5, awaiting: 3 });
    expect(sAll.byFollowUp).toEqual([
      { status: "not_contacted", count: 5 },
      { status: "will_return", count: 0 },
      { status: "not_interested", count: 0 },
      { status: "returned", count: 0 },
    ]);
    expect(sAll.byStage.map((s) => s.count)).toEqual([1, 1, 2, 1, 0]); // delivery case is at the other branch

    const empty = await q.rwrStats(garageId, otherBranchId, "7", db);
    expect(empty.byStage.find((s) => s.stage === "delivery")!.count).toBe(1);
  });

  it("filters the list by tab, reason and search", async () => {
    const awaiting = await q.listRwrCases(garageId, branchId, { period: "all", tab: "awaiting" }, { page: 1, size: 25 }, db);
    expect(awaiting.total).toBe(3);
    const back = await q.listRwrCases(garageId, branchId, { period: "all", tab: "handed_back" }, { page: 1, size: 25 }, db);
    expect(back.rows.map((r) => r.reason).sort()).toEqual(["cost_too_high", "diagnosis_only"]);
    const byReason = await q.listRwrCases(garageId, branchId, all("30", { reason: "cost_too_high" }), { page: 1, size: 25 }, db);
    expect(byReason.total).toBe(2);
    expect(byReason.rows[0]!.jobId).toBe(cases.costToday!.jobId); // newest first
    const search = await q.listRwrCases(garageId, branchId, all("all", { q: "HYPERLINK" }), { page: 1, size: 25 }, db);
    expect(search.rows).toHaveLength(1);
  });

  it("saves follow-up with a timeline entry and activity", async () => {
    const { caseId, jobId } = cases.elsewhere20!;
    await db.transaction((tx) => svc.updateFollowUp(tx, ctx, caseId, { status: "will_return", notes: "Will come after salary", followUpOn: "2026-12-01" }));
    const [c] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.id, caseId));
    expect(c).toMatchObject({ followUpStatus: "will_return", followUpNotes: "Will come after salary" });
    expect(c!.followUpAt!.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    const events = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, "rwr_follow_up")));
    expect(events).toHaveLength(1);
    const logs = await db.select().from(schema.activityLog).where(eq(schema.activityLog.entityId, caseId));
    expect(logs.map((l) => l.action)).toEqual(["update"]);
    await expect(db.transaction((tx) => svc.updateFollowUp(tx, ctx, caseId, { status: "returned" as never }))).rejects.toThrow(svc.RwrError);
    const s = await q.rwrStats(garageId, branchId, "all", db);
    expect(s.byFollowUp.find((f) => f.status === "will_return")!.count).toBe(1);
  });

  it("marks handed back once, closing the visit", async () => {
    const { caseId, jobId } = cases.parts60!;
    await db.transaction((tx) => svc.markHandedBack(tx, ctx, caseId));
    const [c] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.id, caseId));
    const [j] = await db.select().from(schema.job).where(eq(schema.job.id, jobId));
    expect(c!.handedBackAt).toBeInstanceOf(Date);
    expect(j!.closedAt).toBeInstanceOf(Date);
    const events = await db.select().from(schema.jobEvent).where(and(eq(schema.jobEvent.jobId, jobId), eq(schema.jobEvent.type, "rwr_handed_back")));
    expect(events).toHaveLength(1);
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, caseId), eq(schema.activityLog.action, "status_change")));
    expect(logs).toHaveLength(1);
    await expect(db.transaction((tx) => svc.markHandedBack(tx, ctx, caseId))).rejects.toThrow(/already handed back/);
  });

  it("shows the returned visit once the customer checks in again", async () => {
    // A real RWR from check-in, then the customer comes back.
    const vehicleId = await addVehicle(`MH-14-RT-${stamp.slice(-4)}`);
    const first = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId, source: "walk_in", complaint: "AC not cooling", odometerIn: 30500 }));
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, first.id, { reason: "cost_too_high", note: "Wants a second quote" }));
    const [c] = await db.select().from(schema.rwrCase).where(eq(schema.rwrCase.jobId, first.id));
    const again = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId, source: "walk_in", complaint: "AC not cooling", odometerIn: 30620 }));

    const detail = await q.getRwrCase(garageId, [branchId], c!.id, db);
    expect(detail!.case.followUpStatus).toBe("returned");
    expect(detail!.returnedJob).toEqual({ id: again.id, jobNumber: again.jobNumber });
    expect(detail!.case.stage).toBe("check_in");
    expect(await q.getRwrCase(garageId, [otherBranchId], c!.id, db)).toBeNull();

    const list = await q.listRwrCases(garageId, branchId, all("7", { q: first.jobNumber }), { page: 1, size: 25 }, db);
    expect(list.rows[0]).toMatchObject({ followUpStatus: "returned", returnedJobNumber: again.jobNumber });
    await expect(db.transaction((tx) => svc.updateFollowUp(tx, ctx, c!.id, { status: "not_interested" }))).rejects.toThrow(/follow-up is closed/);
  });
});
