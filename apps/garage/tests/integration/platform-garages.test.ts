import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Db } from "@bms-carvolf/core/server/db";
import type { PlatformContext } from "@bms-carvolf/core/server/auth/session";
import { can, enabledModules, landingPath, sanitizePermissions } from "@bms-carvolf/authorization/access";
import { gstinChecksumValid } from "@bms-carvolf/core/lib/validation";
import { PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { DEFAULT_PRODUCTS } from "@bms-carvolf/config/products";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import { hashInviteToken, inviteIdentifier } from "@bms-carvolf/core/features/staff/invite-token";
import { provisionSchema, type ProvisionInput } from "@bms-carvolf/core/features/platform/garages/schemas";
import type { LoginDirectory } from "@bms-carvolf/core/features/platform/provision";

/*
 * The route handler test runs the real DAL (assertPlatform → getContext). Only the edges are
 * faked: Better Auth's session lookup, Next's request headers/cookies and cacheLife.
 */
const session = vi.hoisted(() => ({ user: null as null | { id: string; name: string; email: string } }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined }));
/*
 * A real session row per person, tagged with this app, created the first time they sign in here.
 * Created once only: when the code under test revokes it (deletes the row), it stays revoked.
 */
const signedIn = vi.hoisted(() => new Set<string>());
vi.mock("@bms-carvolf/core/server/auth/auth", async () => {
  const { db } = await import("@bms-carvolf/core/server/db");
  const s = await import("@bms-carvolf/database/schema");
  const { sessionPolicy } = await import("@bms-carvolf/authorization/session-policy");
  const { appSurface } = await import("@bms-carvolf/authorization/surface");
  return {
    auth: {
      api: {
        getSession: async () => {
          if (!session.user) return null;
          const id = `pgs-${session.user.id}`;
          if (!signedIn.has(id)) {
            signedIn.add(id);
            await db.insert(s.session).values({ id, token: id, userId: session.user.id, app: sessionPolicy(appSurface()).app, expiresAt: new Date(Date.now() + 3_600_000) });
          }
          return { user: session.user, session: { id } };
        },
      },
    },
  };
});

const url = process.env.TEST_DATABASE_URL;

function validGstin(stateCode: string): string {
  const base = `${stateCode}ABCDE1234F1Z`;
  for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (gstinChecksumValid(base + c)) return base + c;
  throw new Error("no checksum");
}

describe.skipIf(!url)("platform garages (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" }) as unknown as Db;
  const stamp = Date.now().toString().slice(-8);
  const adminId = `pg-admin-${stamp}`;
  const outsiderId = `pg-outsider-${stamp}`;
  const emailDomain = `pg${stamp}.example.test`;
  let ctx: PlatformContext;
  let stateId = "";
  let gstCode = "";
  let planId = "";
  let categoryId = "";
  const garageIds: string[] = [];
  let provision: typeof import("@bms-carvolf/core/features/platform/provision");
  let service: typeof import("@bms-carvolf/core/features/platform/garages/service");

  /** Better Auth's adapter, faked on the test database (users without passwords). */
  const directory: LoginDirectory = {
    async findByEmail(email) {
      const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
      if (!u) return null;
      const [a] = await db.select({ id: schema.account.id }).from(schema.account).where(and(eq(schema.account.userId, u.id), eq(schema.account.providerId, "credential")));
      return { id: u.id, hasPassword: Boolean(a) };
    },
    async create({ email, name }) {
      const id = `pg-${randomUUID()}`;
      await db.insert(schema.user).values({ id, email, name });
      return { id };
    },
    async remove(userId) {
      await db.delete(schema.user).where(eq(schema.user.id, userId));
    },
  };

  const input = (over: { code?: string; owner?: string; requiresApproval?: boolean; members?: ProvisionInput["team"]["members"] } = {}): ProvisionInput => ({
    basic: {
      name: "Shree Ganesh Motors",
      code: over.code ?? "",
      type: "multi_brand",
      gstin: validGstin(gstCode),
      email: "workshop@example.test",
      phone: "0141 2345678",
      addressLine1: "Plot 14, Tonk Road",
      stateId,
      cityId: "",
      pincode: "302015",
    },
    team: {
      owner: { name: "Mahesh Sharma", email: `${over.owner ?? "owner"}@${emailDomain}`, phone: "98290 12345" },
      members: over.members ?? [],
    },
    // No categories sent: a new garage gets every service its plan offers.
    plan: { planId, cycle: "monthly", startTrial: true, serviceIds: [] },
    preferences: { requiresApproval: over.requiresApproval ?? false },
  });

  const create = async (i: ProvisionInput) => {
    const r = await provision.createGarage(db, ctx, provisionSchema.parse(i), directory);
    if (r.ok) garageIds.push(r.result.garageId);
    return r;
  };

  beforeAll(async () => {
    provision = await import("@bms-carvolf/core/features/platform/provision");
    service = await import("@bms-carvolf/core/features/platform/garages/service");
    await db.insert(schema.user).values([
      { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` },
      { id: outsiderId, name: "Garage Person", email: `${outsiderId}@example.test` },
    ]);
    await db.insert(schema.platformAdmin).values({ userId: adminId, role: "super_admin", status: "active" });
    ctx = {
      user: { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` },
      mustChangePassword: false,
      mustSetUpMfa: false,
      support: false,
      supportGrant: null,
    seesAllBranches: false,
      platform: { role: "super_admin", areas: ["garages"] },
      memberships: [],
      garage: null,
      staff: null,
      branches: [],
      branch: null,
      access: null,
      products: [],
      garageModules: [],
    };
    const [st] = await db.select({ id: schema.state.id, gstCode: schema.state.gstCode }).from(schema.state).limit(1);
    if (st) {
      stateId = st.id;
      gstCode = st.gstCode;
    } else {
      const [row] = await db.insert(schema.state).values({ name: `Test State ${stamp}`, code: "ZZ", gstCode: "99" }).returning();
      stateId = row!.id;
      gstCode = row!.gstCode;
    }
    const [p] = await db
      .insert(schema.plan)
      .values({ code: `pg-pro-${stamp}`, name: "Test Professional", priceMonthly: 2999_00, priceYearly: 2490_00, maxBranches: 1, maxStaff: 3, maxVehiclesPerMonth: 500, trialDays: 14, isPublic: false })
      .returning();
    planId = p!.id;
    await db.insert(schema.planModule).values(PLAN_MODULE_DEFAULTS.professional!.map((moduleKey) => ({ planId, moduleKey })));
    const [cat] = await db.insert(schema.serviceCategory).values({ name: `Test Category ${stamp}` }).returning();
    categoryId = cat!.id;
    const svc = await db
      .insert(schema.serviceMaster)
      .values([
        { categoryId, name: "Periodic Service", defaultPrice: 2499_00, defaultMinutes: 180 },
        { categoryId, name: "Wheel Alignment", defaultPrice: 600_00, defaultMinutes: 45 },
        { categoryId, name: "Ceramic Coating", defaultPrice: 18000_00, defaultMinutes: 960 },
      ])
      .returning();
    // The plan offers only the first two; provisioning must respect plan_service.
    await db.insert(schema.planService).values(svc.slice(0, 2).map((s) => ({ planId, serviceId: s.id })));
  });

  afterAll(async () => {
    if (garageIds.length) await db.delete(schema.garage).where(inArray(schema.garage.id, garageIds));
    await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    await db.delete(schema.serviceMaster).where(eq(schema.serviceMaster.categoryId, categoryId));
    await db.delete(schema.serviceCategory).where(eq(schema.serviceCategory.id, categoryId));
    await db.delete(schema.user).where(like(schema.user.email, `%@${emailDomain}`));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.actorId, adminId));
    await db.delete(schema.securityEvent).where(inArray(schema.securityEvent.userId, [adminId, outsiderId]));
    await db.delete(schema.user).where(inArray(schema.user.id, [adminId, outsiderId]));
    await pool.end();
    const real = await import("@bms-carvolf/core/server/db");
    await real.db.$client.end();
  });

  it("provisions a complete garage whose owner resolves to full access", async () => {
    const r = await create(input({ members: [{ name: "Ravi Kumar", email: "", phone: "", roleKey: "technician" }] }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const { garageId, code, invites } = r.result;
    expect(code).toMatch(/^CVG\d{3,}$/);
    expect(r.result.status).toBe("trial");

    const [g] = await db.select().from(schema.garage).where(eq(schema.garage.id, garageId));
    expect(g!.requiresApproval).toBe(false);
    expect(g!.approvedBy).toBe(adminId);
    const branches = await db.select().from(schema.branch).where(eq(schema.branch.garageId, garageId));
    expect(branches).toHaveLength(1);
    expect(branches[0]!.isPrimary).toBe(true);
    expect(branches[0]!.gstin).toBe(validGstin(gstCode));

    const roles = await db.select().from(schema.role).where(eq(schema.role.garageId, garageId));
    expect(roles.map((x) => x.key).sort()).toEqual(ROLE_TEMPLATES.map((t) => t.key).sort());

    const team = await db
      .select({ id: schema.staff.id, userId: schema.staff.userId, roleKey: schema.role.key, permissions: schema.role.permissions, code: schema.staff.employeeCode })
      .from(schema.staff)
      .innerJoin(schema.role, eq(schema.staff.roleId, schema.role.id))
      .where(eq(schema.staff.garageId, garageId))
      .orderBy(schema.staff.employeeCode);
    expect(team.map((t) => [t.code, t.roleKey])).toEqual([
      ["EMP-0001", "garage_admin"],
      ["EMP-0002", "technician"],
    ]);
    const owner = team[0]!;
    expect(owner.userId).toBeTruthy();
    expect(team[1]!.userId).toBeNull(); // no email, no login
    const homes = await db.select().from(schema.staffBranch).where(eq(schema.staffBranch.staffId, owner.id));
    expect(homes).toEqual([{ staffId: owner.id, branchId: branches[0]!.id, isHome: true }]);

    const subs = await db.select().from(schema.garageSubscription).where(eq(schema.garageSubscription.garageId, garageId));
    expect(subs).toHaveLength(1);
    expect(subs[0]!.status).toBe("trialing");
    expect(subs[0]!.price).toBe(2999_00);
    const trialDays = Math.round((subs[0]!.trialEndsAt!.getTime() - subs[0]!.currentPeriodStart.getTime()) / 864e5);
    expect(trialDays).toBe(14);

    // The default product lines, stored in the same transaction; the branch isn't narrowed.
    const lines = await db.select().from(schema.garageProduct).where(eq(schema.garageProduct.garageId, garageId));
    expect(lines.map((l) => l.productKey).sort()).toEqual([...DEFAULT_PRODUCTS].sort());
    expect(lines.every((l) => l.updatedBy === adminId)).toBe(true);
    expect(await db.select().from(schema.branchProduct).where(eq(schema.branchProduct.garageId, garageId))).toHaveLength(0);

    const catalogue = await db.select().from(schema.garageService).where(eq(schema.garageService.garageId, garageId));
    expect(catalogue.map((s) => s.name).sort()).toEqual(["Periodic Service", "Wheel Alignment"]);
    const taxes = await db.select().from(schema.taxRate).where(eq(schema.taxRate.garageId, garageId));
    expect(taxes).toHaveLength(5);
    expect(taxes.filter((t) => t.isDefault)).toHaveLength(1);
    // The CarVolf Inventory Master's active items, copied in as the garage's own parts with no stock yet.
    const active = await db.select({ id: schema.inventoryMaster.id }).from(schema.inventoryMaster).where(eq(schema.inventoryMaster.isActive, true));
    const parts = await db.select({ masterId: schema.part.inventoryMasterId }).from(schema.part).where(eq(schema.part.garageId, garageId));
    expect(parts.map((p) => p.masterId).sort()).toEqual(active.map((a) => a.id).sort());
    expect(await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.garageId, garageId))).toHaveLength(0);

    // The owner's one-time link: only its hash is stored, valid for 72 hours.
    expect(invites).toHaveLength(1);
    const token = invites[0]!.token!;
    const [v] = await db.select().from(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(owner.userId!)));
    expect(v!.value).toBe(hashInviteToken(token));
    expect(v!.value).not.toContain(token);
    expect(Math.round((v!.expiresAt.getTime() - Date.now()) / 36e5)).toBe(72);

    // Access as session.ts resolves it: plan modules ∩ role rights.
    const planModules = (await db.select({ key: schema.planModule.moduleKey }).from(schema.planModule).where(eq(schema.planModule.planId, planId))).map((m) => m.key);
    const access = { modules: enabledModules({ planModules, overrides: [], products: lines.map((l) => l.productKey) }), permissions: sanitizePermissions(owner.permissions) };
    expect(can(access, "staff", "settings")).toBe(true);
    expect(can(access, "inventory", "create")).toBe(true);
    expect(can(access, "subscription", "settings")).toBe(true);
    expect(can(access, "audit", "view")).toBe(false); // not on this plan
    expect(landingPath(access)).toBe("/overview");

    const [log] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage")));
    expect(log!.action).toBe("create");
    expect(log!.actorLabel).toContain("CarVolf");
  });

  it("keeps garage codes unique and cleans up logins when the create fails", async () => {
    const first = await create(input({ code: `T${stamp}`, owner: "first" }));
    expect(first.ok).toBe(true);
    const second = await create(input({ code: `T${stamp}`, owner: "second" }));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.fieldErrors?.["basic.code"]?.[0]).toMatch(/already used/);
    // The owner user created for the failed attempt is removed again.
    expect(await directory.findByEmail(`second@${emailDomain}`)).toBeNull();

    const a = await create(input({ owner: "auto-a" }));
    const b = await create(input({ owner: "auto-b" }));
    if (!a.ok || !b.ok) throw new Error("default-code creates failed");
    expect(a.result.code).not.toBe(b.result.code);
  });

  it("refuses a GSTIN from another state and a team over the plan's staff limit", async () => {
    const wrong = { ...input({ owner: "gst" }), basic: { ...input().basic, gstin: validGstin(gstCode === "27" ? "29" : "27") } };
    const r1 = await create(wrong);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(Object.keys(r1.fieldErrors ?? {})).toContain("basic.gstin");

    // Four staff besides the owner (a Garage Admin, not counted) on a 3-staff plan.
    const crowd = ["Asha", "Vikram", "Imran", "Kavya"].map((name) => ({ name, email: "", phone: "", roleKey: "technician" }));
    const r2 = await create(input({ owner: "crowd", members: crowd }));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.fieldErrors?.["team.members"]?.[0]).toMatch(/allows 3 staff/);
  });

  it("switches product lines: Super Admin only, gated, logged, and never down to none", async () => {
    const { setProductLine } = await import("@bms-carvolf/core/features/platform/products/service");
    const { setProductLineAction } = await import("@bms-carvolf/core/features/platform/products/actions");
    const { garageProductLines } = await import("@bms-carvolf/core/features/platform/products/queries");
    const { garageFilterOptions, listGarages } = await import("@bms-carvolf/core/features/platform/garages/queries");
    const r = await create(input({ owner: "lines" }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const { garageId, code } = r.result;
    const stored = async () => (await db.select().from(schema.garageProduct).where(eq(schema.garageProduct.garageId, garageId))).map((l) => l.productKey).sort();
    const change = (productKey: "garage" | "inventory", enabled: boolean, open = true) =>
      db.transaction((tx) => setProductLine(tx, ctx, { garageId, productKey, enabled, reason: "Sells parts only" }, open));
    const logged = async () =>
      (await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_product")))).map((l) => l.summary);

    // The action, as the console calls it: a Super Admin is stopped by the gate, an Admin by their role.
    const off = { garageId, productKey: "garage", enabled: false, reason: "Sells parts only" };
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    expect(await setProductLineAction(off)).toMatchObject({ ok: false, message: expect.stringMatching(/Can't be switched off yet/) });
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["garages", "features"] }).where(eq(schema.platformAdmin.userId, adminId));
    expect(await setProductLineAction({ ...off, enabled: true })).toMatchObject({ ok: false, message: "Only a Super Admin can do that." });
    await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, adminId));
    expect(await stored()).toEqual(["garage", "inventory"]);
    expect(await logged()).toEqual([]);

    // With the gate open.
    expect(await change("garage", false)).toMatchObject({ changed: true });
    expect(await stored()).toEqual(["inventory"]);
    expect(await change("garage", false)).toMatchObject({ changed: false });
    await expect(change("inventory", false)).rejects.toThrow(/at least one product line/);
    expect(await logged()).toEqual([expect.stringMatching(/switched Garage off for .*: Sells parts only/)]);
    const lines = (await garageProductLines(garageId, db))!.lines;
    expect(lines.map((l) => [l.key, l.on])).toEqual([["garage", false], ["inventory", true]]);
    expect(lines[0]!.included).toContain("Job Cards");

    // The list shows and filters by them.
    const none = { q: code, status: undefined, archived: false, planId: undefined, cityId: undefined };
    const list = async (product: "garage" | "inventory" | undefined) => (await listGarages({ page: 1, size: 100, sort: undefined }, { ...none, product })).rows.map((x) => x.products);
    expect(await list(undefined)).toEqual([["inventory"]]);
    expect(await list("inventory")).toEqual([["inventory"]]);
    expect(await list("garage")).toEqual([]);

    // Switching back on works while the gate is closed.
    expect(await change("garage", true, false)).toMatchObject({ changed: true });
    expect(await stored()).toEqual(["garage", "inventory"]);

    // No rows is the defaults: they count in the filter, and one change keeps the rest.
    await db.delete(schema.garageProduct).where(eq(schema.garageProduct.garageId, garageId));
    expect(await list("garage")).toEqual([["garage", "inventory"]]);
    expect((await garageFilterOptions()).products.every((p) => p.garages > 0)).toBe(true);
    await change("inventory", false);
    expect(await stored()).toEqual(["garage"]);
    session.user = null;
  });

  it("starts a garage pending when approval is required, then approves it", async () => {
    const r = await create(input({ owner: "pending", requiresApproval: true }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.result.status).toBe("pending");
    const id = r.result.garageId;
    await expect(db.transaction((tx) => service.changeGarageStatus(tx, ctx, id, "inactive", "Testing"))).rejects.toThrow(/Approve it first/);
    const approved = await db.transaction((tx) => service.approvePendingGarage(tx, ctx, id));
    expect(approved.status).toBe("trial");
    const [g] = await db.select().from(schema.garage).where(eq(schema.garage.id, id));
    expect(g!.status).toBe("trial");
    expect(g!.approvedBy).toBe(adminId);
    await expect(db.transaction((tx) => service.approvePendingGarage(tx, ctx, id))).rejects.toThrow(/isn't waiting/);
  });

  it("deactivates a garage so the garage app refuses it, and activates it again", async () => {
    const id = garageIds[0]!;
    await db.transaction((tx) => service.changeGarageStatus(tx, ctx, id, "inactive", "Owner asked to pause"));
    const [g] = await db.select({ status: schema.garage.status }).from(schema.garage).where(eq(schema.garage.id, id));
    expect(g!.status).toBe("inactive");

    // The owner signs in: the DAL resolves the garage but assertGarage refuses it.
    const [owner] = await db
      .select({ userId: schema.staff.userId })
      .from(schema.staff)
      .where(and(eq(schema.staff.garageId, id), like(schema.staff.employeeCode, "%_0001")));
    const [u] = await db.select().from(schema.user).where(eq(schema.user.id, owner!.userId!));
    session.user = { id: u!.id, name: u!.name, email: u!.email };
    const { assertGarage, getContext, ForbiddenError } = await import("@bms-carvolf/core/server/auth/session");
    const seen = await getContext();
    expect(seen?.garage?.id).toBe(id);
    expect(seen?.garage?.status).toBe("inactive");
    await expect(assertGarage()).rejects.toBeInstanceOf(ForbiddenError);
    session.user = null;

    await expect(db.transaction((tx) => service.changeGarageStatus(tx, ctx, id, "suspended"))).rejects.toThrow(/reason/);
    const back = await db.transaction((tx) => service.changeGarageStatus(tx, ctx, id, "active"));
    expect(back.status).toBe("trial"); // matches the live trial subscription
  });

  it("export refuses anyone outside the console and serves CSV to a console user", async () => {
    const { GET } = await import("@/app/admin/garages/export/route");
    const req = () => new Request("http://localhost/admin/garages/export?status=trial");

    session.user = null;
    expect((await GET(req())).status).toBe(403);

    session.user = { id: outsiderId, name: "Garage Person", email: `${outsiderId}@example.test` };
    expect((await GET(req())).status).toBe(403);

    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    const ok = await GET(req());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/csv");
    const body = await ok.text();
    expect(body.split("\r\n")[0]).toContain("Code,Garage,Status,Owner");
    session.user = null;
  });

  it("edits a garage's profile and primary-branch address, keeps the branch GSTIN in step and logs the change", async () => {
    const r = await create(input({ owner: "edit" }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const { garageDetailsSchema } = await import("@bms-carvolf/core/features/platform/garages/schemas");
    const [before] = await db.select().from(schema.garage).where(eq(schema.garage.id, id));
    const details = (over: Record<string, string> = {}) =>
      garageDetailsSchema.parse({
        name: "Shree Ganesh Motors & Detailing",
        legalName: "Shree Ganesh Motors Pvt Ltd",
        type: "detailing_studio",
        gstin: before!.gstin ?? "",
        pan: "ABCDE1234F",
        phone: "0141 2345678",
        email: "accounts@shreeganesh.example.test",
        website: "www.shreeganesh.example.test",
        addressLine1: "Plot 22, Malviya Nagar",
        addressLine2: "Near Gaurav Tower",
        stateId,
        cityId: "",
        pincode: "302017",
        ...over,
      });

    await db.transaction((tx) => service.updateGarageDetails(tx, ctx, id, details()));
    const [g] = await db.select().from(schema.garage).where(eq(schema.garage.id, id));
    expect(g).toMatchObject({ name: "Shree Ganesh Motors & Detailing", legalName: "Shree Ganesh Motors Pvt Ltd", type: "detailing_studio", pan: "ABCDE1234F", code: before!.code });
    expect(g!.website).toBe("https://www.shreeganesh.example.test");
    const [main] = await db.select().from(schema.branch).where(and(eq(schema.branch.garageId, id), eq(schema.branch.isPrimary, true)));
    expect(main).toMatchObject({ addressLine1: "Plot 22, Malviya Nagar", addressLine2: "Near Gaurav Tower", pincode: "302017" });

    // A new GSTIN follows to the primary branch, which carried the garage's.
    const nextGstin = validGstin(gstCode).replace(/^(\d\d)ABCDE/, "$1PQRSX");
    const fixed = (() => {
      const base = nextGstin.slice(0, 14);
      for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (gstinChecksumValid(base + c)) return base + c;
      throw new Error("no checksum");
    })();
    await db.transaction((tx) => service.updateGarageDetails(tx, ctx, id, details({ gstin: fixed })));
    const [b2] = await db.select({ gstin: schema.branch.gstin }).from(schema.branch).where(eq(schema.branch.id, main!.id));
    expect(b2!.gstin).toBe(fixed);

    const [log] = await db
      .select()
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.garageId, id), eq(schema.activityLog.action, "update"), eq(schema.activityLog.entityType, "garage")))
      .orderBy(schema.activityLog.createdAt)
      .limit(1);
    expect(log!.summary).toMatch(/Edited details of Shree Ganesh Motors & Detailing/);
    expect(log!.before).toMatchObject({ name: "Shree Ganesh Motors", addressLine1: "Plot 14, Tonk Road" });

    await expect(db.transaction((tx) => service.updateGarageDetails(tx, ctx, id, details({ gstin: fixed })))).rejects.toThrow(/Nothing changed/);
    const otherState = gstCode === "27" ? "29" : "27";
    await expect(db.transaction((tx) => service.updateGarageDetails(tx, ctx, id, details({ gstin: validGstin(otherState) })))).rejects.toMatchObject({
      fieldErrors: { gstin: [expect.stringMatching(/registered in another state/)] },
    });

    // Locked details print on tax invoices: an Admin with the Garages area can't change them.
    const actions = await import("@bms-carvolf/core/features/platform/garages/actions");
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["garages"] }).where(eq(schema.platformAdmin.userId, adminId));
    try {
      const [unchanged] = await db.select().from(schema.garage).where(eq(schema.garage.id, id));
      expect(await actions.saveGarageDetails(id, details({ legalName: "Someone Else Pvt Ltd" }))).toMatchObject({ ok: false, message: expect.stringMatching(/Only a Super Admin/) });
      const [after] = await db.select().from(schema.garage).where(eq(schema.garage.id, id));
      expect(after!.legalName).toBe(unchanged!.legalName);
    } finally {
      await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, adminId));
    }
    // A Super Admin still can.
    expect(await actions.saveGarageDetails(id, details({ legalName: "Shree Ganesh Motors LLP" }))).toMatchObject({ ok: true });
    session.user = null;
  });

  it("shows the owner's set-password link to Super Admins only (F-06)", async () => {
    const r = await create(input({ owner: "link" }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const actions = await import("@bms-carvolf/core/features/platform/garages/actions");
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["garages"] }).where(eq(schema.platformAdmin.userId, adminId));
    try {
      const asAdmin = await actions.resendOwnerInvite(id);
      expect(asAdmin).toMatchObject({ ok: true, data: { url: null, message: expect.stringMatching(/Super Admin/) } });
    } finally {
      await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, adminId));
    }
    const asSuper = await actions.resendOwnerInvite(id);
    expect(asSuper).toMatchObject({ ok: true, data: { url: expect.stringContaining("token=") } });
    session.user = null;
  });

  it("archives a garage so nobody at it can sign in, then restores it unchanged", async () => {
    const r = await create(input({ owner: "archive" }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const code = r.result.code;

    await expect(db.transaction((tx) => service.archiveGarage(tx, ctx, id, "WRONG", "Closed down"))).rejects.toThrow(/Type .* to confirm/);
    await expect(db.transaction((tx) => service.restoreGarage(tx, ctx, id, code))).rejects.toThrow(/isn't archived/);
    await expect(db.transaction((tx) => service.eraseGarage(tx, ctx, id, code))).rejects.toThrow(/isn't archived/);

    await db.transaction((tx) => service.archiveGarage(tx, ctx, id, code.toLowerCase().toUpperCase(), "Owner closed the workshop"));
    const [g] = await db.select({ deletedAt: schema.garage.deletedAt, status: schema.garage.status }).from(schema.garage).where(eq(schema.garage.id, id));
    expect(g!.deletedAt).not.toBeNull();

    const [owner] = await db.select({ userId: schema.staff.userId }).from(schema.staff).where(and(eq(schema.staff.garageId, id), like(schema.staff.employeeCode, "%_0001")));
    const [u] = await db.select().from(schema.user).where(eq(schema.user.id, owner!.userId!));
    session.user = { id: u!.id, name: u!.name, email: u!.email };
    const { getContext } = await import("@bms-carvolf/core/server/auth/session");
    expect((await getContext())?.garage).toBeNull();
    session.user = null;

    const { listGarages } = await import("@bms-carvolf/core/features/platform/garages/queries");
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    const live = await listGarages({ page: 1, size: 100, sort: undefined }, { q: code, status: undefined, archived: false, planId: undefined, cityId: undefined, product: undefined });
    const archived = await listGarages({ page: 1, size: 100, sort: undefined }, { q: code, status: undefined, archived: true, planId: undefined, cityId: undefined, product: undefined });
    expect(live.rows.map((x) => x.id)).not.toContain(id);
    expect(archived.rows.find((x) => x.id === id)?.archivedAt).toBeInstanceOf(Date);
    session.user = null;

    await db.transaction((tx) => service.restoreGarage(tx, ctx, id, code));
    const [back] = await db.select({ deletedAt: schema.garage.deletedAt, status: schema.garage.status }).from(schema.garage).where(eq(schema.garage.id, id));
    expect(back).toMatchObject({ deletedAt: null, status: g!.status });
  });

  it("erases an archived garage with all its records, and only the logins used nowhere else", async () => {
    const r = await create(input({ owner: "erase", members: [{ name: "Ravi Kumar", email: `ravi@${emailDomain}`, phone: "", roleKey: "technician" }] }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const code = r.result.code;
    const [main] = await db.select({ id: schema.branch.id }).from(schema.branch).where(eq(schema.branch.garageId, id));
    const branchId = main!.id;

    // Ravi also works at another garage: his login must survive the erase.
    const ravi = await db.select({ userId: schema.staff.userId }).from(schema.staff).where(and(eq(schema.staff.garageId, id), eq(schema.staff.email, `ravi@${emailDomain}`)));
    const raviId = ravi[0]!.userId!;
    const other = garageIds[0]!;
    const [otherRole] = await db.select({ id: schema.role.id }).from(schema.role).where(and(eq(schema.role.garageId, other), eq(schema.role.key, "technician")));
    await db.insert(schema.staff).values({ garageId: other, userId: raviId, roleId: otherRole!.id, name: "Ravi Kumar", employeeCode: `EMP-R${stamp}` });
    const [ownerRow] = await db.select({ userId: schema.staff.userId }).from(schema.staff).where(and(eq(schema.staff.garageId, id), like(schema.staff.employeeCode, "%_0001")));
    const ownerId = ownerRow!.userId!;

    // Records whose links block a plain delete: job → customer/vehicle/branch, invoice → job, payment allocation → invoice, stock → part.
    const [c] = await db.insert(schema.customer).values({ garageId: id, code: "CU-0001", name: "Rahul Sharma", phone: "+919820125533" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId: id, customerId: c!.id, make: "Honda", model: "City", registrationNo: "RJ-14-AB-1122", registrationKey: `RJ14AB${stamp}`, qrToken: `qr-erase-${stamp}` })
      .returning();
    const [j] = await db.insert(schema.job).values({ garageId: id, branchId, customerId: c!.id, vehicleId: v!.id, jobNumber: `${code}_0001` }).returning();
    expect(j!.productKey).toBe("garage"); // a visit is a Garage job unless it says otherwise
    await db.insert(schema.branchProduct).values({ garageId: id, branchId, productKey: "garage" });
    const [inv] = await db.insert(schema.invoice).values({ garageId: id, branchId, jobId: j!.id, customerId: c!.id, customerName: "Rahul Sharma", status: "issued" }).returning();
    const [pay] = await db.insert(schema.payment).values({ garageId: id, branchId, customerId: c!.id, receiptNumber: `RCT-${stamp}`, method: "cash", amount: 1000_00 }).returning();
    await db.insert(schema.paymentAllocation).values({ paymentId: pay!.id, invoiceId: inv!.id, amount: 1000_00 });
    const [p] = await db.insert(schema.part).values({ garageId: id, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 500_00, purchasePrice: 400_00, taxRate: 1800 }).returning();
    const { adjustStock } = await import("@bms-carvolf/core/server/inventory/stock");
    await db.transaction((tx) => adjustStock(tx, { garageId: id, branchId, partId: p!.id, userId: adminId }, { quantity: "10", reason: "opening" }));

    await db.transaction((tx) => service.archiveGarage(tx, ctx, id, code, "Garage closed; owner asked for erasure"));
    const [spare] = await db.insert(schema.part).values({ garageId: id, partNumber: "SR-1", name: "Returned part", sellingPrice: 100_00 }).returning();
    const [sup] = await db.insert(schema.supplier).values({ garageId: id, name: "City Spares" }).returning();
    const [ret] = await db.insert(schema.supplierReturn).values({ garageId: id, branchId, supplierId: sup!.id, number: "SR-0001", reason: "damaged", stockMoved: false }).returning();
    await db.insert(schema.supplierReturnLine).values({ garageId: id, returnId: ret!.id, partId: spare!.id, quantity: "1", taxRate: 1800 });
    const [bill] = await db.insert(schema.supplierBill).values({ garageId: id, branchId, supplierId: sup!.id, supplierBillNo: "77", billDate: "2026-11-01", financialYear: "2026-27", dueDate: "2026-11-01", status: "posted", total: 200_00, amountPaid: 100_00, amountCredited: 50_00 }).returning();
    await db.insert(schema.supplierBillLine).values({ garageId: id, billId: bill!.id, partId: spare!.id, description: "Returned part", quantity: "1", unitCost: 200_00, taxRate: 0 });
    const [paid] = await db.insert(schema.supplierPayment).values({ garageId: id, branchId, supplierId: sup!.id, number: "SP-0001", method: "cash", amount: 100_00, paidOn: "2026-11-02" }).returning();
    await db.insert(schema.supplierPaymentAllocation).values({ garageId: id, paymentId: paid!.id, billId: bill!.id, amount: 100_00 });
    await db.insert(schema.supplierCreditAllocation).values({ garageId: id, returnId: ret!.id, billId: bill!.id, amount: 50_00 });
    const [second] = await db.insert(schema.branch).values({ garageId: id, code: "TWO", name: "Second" }).returning();
    const [move] = await db.insert(schema.stockTransfer).values({ garageId: id, number: "ST-0001", fromBranchId: branchId, toBranchId: second!.id, status: "sent" }).returning();
    await db.insert(schema.stockTransferLine).values({ garageId: id, transferId: move!.id, partId: spare!.id, quantity: "1" });

    const erased = await db.transaction((tx) => service.eraseGarage(tx, ctx, id, code));
    expect(erased.logins).toBe(1); // the owner; Ravi works elsewhere too

    for (const t of [schema.garage, schema.branch, schema.customer, schema.vehicle, schema.job, schema.invoice, schema.payment, schema.part, schema.stockMovement, schema.supplier, schema.supplierReturn, schema.supplierBill, schema.supplierPayment, schema.stockTransfer, schema.staff, schema.garageProduct, schema.branchProduct] as const) {
      const rows = await db.select().from(t as typeof schema.customer).where(eq((t as typeof schema.customer).garageId ?? (t as typeof schema.garage).id, id));
      expect(rows).toHaveLength(0);
    }
    expect(await db.select().from(schema.user).where(eq(schema.user.id, ownerId))).toHaveLength(0);
    expect(await db.select().from(schema.user).where(eq(schema.user.id, raviId))).toHaveLength(1);
    const [log] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, id), eq(schema.activityLog.action, "delete")));
    expect(log).toMatchObject({ garageId: null });
    expect(log!.summary).toMatch(new RegExp(`Erased .*\\(${code}\\)`));
    garageIds.splice(garageIds.indexOf(id), 1);
  });

  it("gives the owner a temporary password that only opens Change Password until it's replaced", async () => {
    const r = await create(input({ owner: "temp" }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const [owner] = await db.select({ userId: schema.staff.userId }).from(schema.staff).where(and(eq(schema.staff.garageId, id), like(schema.staff.employeeCode, "%_0001")));
    const ownerId = owner!.userId!;
    await db.insert(schema.session).values({ id: `s-${stamp}`, token: `t-${stamp}`, userId: ownerId, expiresAt: new Date(Date.now() + 86_400_000) });
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(ownerId)))).toHaveLength(1);

    const issued = await db.transaction((tx) => service.setOwnerTemporaryPassword(tx, ctx, id, async (pw) => `hashed:${pw}`));
    expect(issued.password).toMatch(/^[a-zA-Z2-9]{4}-[a-zA-Z2-9]{4}-[a-zA-Z2-9]{4}$/);
    const [cred] = await db.select().from(schema.account).where(and(eq(schema.account.userId, ownerId), eq(schema.account.providerId, "credential")));
    expect(cred!.password).toBe(`hashed:${issued.password}`);
    const [u] = await db.select().from(schema.user).where(eq(schema.user.id, ownerId));
    expect(u!.mustChangePassword).toBe(true);
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, ownerId))).toHaveLength(0);
    expect(await db.select().from(schema.verification).where(eq(schema.verification.identifier, inviteIdentifier(ownerId)))).toHaveLength(0);
    const [log] = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, id), eq(schema.activityLog.entityType, "staff")));
    expect(log!.summary).toMatch(/temporary password/);
    expect(JSON.stringify(log)).not.toContain(issued.password);

    // Signed in with it: the garage resolves, but every guard refuses until the password is changed.
    session.user = { id: ownerId, name: u!.name, email: u!.email };
    const { assertGarage, assertCan, getContext, homeFor, ForbiddenError } = await import("@bms-carvolf/core/server/auth/session");
    const seen = await getContext();
    expect(seen?.mustChangePassword).toBe(true);
    expect(homeFor(seen!)).toBe("/change-password");
    await expect(assertGarage()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assertCan("job_sheets", "view")).rejects.toThrow(/Choose your own password first/);
    session.user = null;

    // A CarVolf admin's login is never reset through a garage.
    await db.insert(schema.platformAdmin).values({ userId: ownerId, role: "admin", status: "active" });
    await expect(db.transaction((tx) => service.setOwnerTemporaryPassword(tx, ctx, id, async (pw) => pw))).rejects.toThrow(/Admin Users/);
    await db.delete(schema.platformAdmin).where(eq(schema.platformAdmin.userId, ownerId));
  });

  it("opens a garage in support mode for a Super Admin only, with the garage's Garage Admin rights", async () => {
    const id = garageIds[0]!;
    const { getContext, assertCan, SUPPORT_COOKIE } = await import("@bms-carvolf/core/server/auth/session");
    const { SUPPORT_STAFF_ID, actingStaffId } = await import("@bms-carvolf/core/lib/support");
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };

    // The old cookie (a bare garage id) opens nothing: only a support grant does (G2).
    jar.set(SUPPORT_COOKIE, id);
    expect((await getContext())?.support).toBe(false);

    const [grant] = await db
      .insert(schema.supportGrant)
      .values({ garageId: id, adminUserId: adminId, reason: "Owner asked for help with job cards", expiresAt: new Date(Date.now() + 3_600_000) })
      .returning();
    jar.set(SUPPORT_COOKIE, grant!.id);
    const seen = await getContext();
    expect(seen).toMatchObject({ support: true, garage: { id }, staff: { id: SUPPORT_STAFF_ID, roleKey: "garage_admin", roleName: "CarVolf Support" } });
    expect(seen?.supportGrant).toEqual({ id: grant!.id, expiresAt: grant!.expiresAt.toISOString() });
    expect(seen?.branches.length).toBeGreaterThan(0);
    expect(actingStaffId(seen!)).toBeNull();
    await expect(assertCan("staff", "edit")).resolves.toMatchObject({ support: true });

    // A console Admin (not Super Admin) with the same cookie gets no garage at all.
    await db.update(schema.platformAdmin).set({ role: "admin", areas: ["garages"] }).where(eq(schema.platformAdmin.userId, adminId));
    expect((await getContext())?.garage).toBeNull();
    await db.update(schema.platformAdmin).set({ role: "super_admin", areas: [] }).where(eq(schema.platformAdmin.userId, adminId));

    // Expired or ended grants open nothing, whatever the cookie says.
    await db.update(schema.supportGrant).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.supportGrant.id, grant!.id));
    expect((await getContext())?.support).toBe(false);
    await db.update(schema.supportGrant).set({ expiresAt: new Date(Date.now() + 3_600_000), endedAt: new Date(), endReason: "exited" }).where(eq(schema.supportGrant.id, grant!.id));
    expect((await getContext())?.support).toBe(false);

    // Someone else's grant id in the cookie opens nothing either.
    const [other] = await db
      .insert(schema.supportGrant)
      .values({ garageId: id, adminUserId: outsiderId, reason: "Not this admin's grant", expiresAt: new Date(Date.now() + 3_600_000) })
      .returning();
    jar.set(SUPPORT_COOKIE, other!.id);
    expect((await getContext())?.support).toBe(false);
    session.user = null;
    jar.clear();
  });

  it("Open Garage needs a reason, keeps one garage at a time, and Exit ends the grant on record", async () => {
    const [first, second] = [garageIds[0]!, garageIds[1] ?? garageIds[0]!];
    const { getContext, SUPPORT_COOKIE } = await import("@bms-carvolf/core/server/auth/session");
    const { openGarageAsSupport, exitGarageSupport } = await import("@bms-carvolf/core/features/platform/support/actions");
    const { issueSupportCode } = await import("@bms-carvolf/core/features/platform/support/code");
    const codeFor = async (garageId: string) => (await db.transaction((tx) => issueSupportCode(tx, garageId, adminId))).code;
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };

    expect(await openGarageAsSupport(first, { reason: "", code: "123456" })).toMatchObject({ ok: false, fieldErrors: { reason: [expect.stringMatching(/Say why/)] } });
    expect(jar.has(SUPPORT_COOKIE)).toBe(false);

    expect(await openGarageAsSupport(first, { reason: "Owner can't close job card JC-0142", code: await codeFor(first) })).toMatchObject({ ok: true });
    const firstGrant = jar.get(SUPPORT_COOKIE)!;
    expect((await getContext())?.supportGrant?.id).toBe(firstGrant);

    expect(await openGarageAsSupport(second, { reason: "Checking the other branch's invoices", code: await codeFor(second) })).toMatchObject({ ok: true });
    const [replaced] = await db.select().from(schema.supportGrant).where(eq(schema.supportGrant.id, firstGrant));
    expect(replaced).toMatchObject({ endReason: "replaced" });
    expect(replaced!.endedAt).not.toBeNull();

    const secondGrant = jar.get(SUPPORT_COOKIE)!;
    expect(await exitGarageSupport()).toMatchObject({ ok: true });
    expect(jar.has(SUPPORT_COOKIE)).toBe(false);
    const [exited] = await db.select().from(schema.supportGrant).where(eq(schema.supportGrant.id, secondGrant));
    expect(exited).toMatchObject({ endReason: "exited", reason: "Checking the other branch's invoices" });
    const trail = await db.select({ event: schema.securityEvent.event, detail: schema.securityEvent.detail }).from(schema.securityEvent).where(eq(schema.securityEvent.userId, adminId));
    expect(trail.filter((e) => e.event === "support_opened")).toHaveLength(2);
    expect(trail.filter((e) => e.event === "support_closed").map((e) => (e.detail as { reason: string }).reason).sort()).toEqual(["exited", "replaced"]);

    // The cookie alone no longer works once the grant has ended.
    jar.set(SUPPORT_COOKIE, secondGrant);
    expect((await getContext())?.support).toBe(false);
    session.user = null;
    jar.clear();
  });

  it("Open Garage needs the garage's own support code: single use, expiring, locked after 5 wrong tries", async () => {
    const id = garageIds[0]!;
    const { SUPPORT_COOKIE, getContext } = await import("@bms-carvolf/core/server/auth/session");
    const { openGarageAsSupport, exitGarageSupport } = await import("@bms-carvolf/core/features/platform/support/actions");
    const { issueSupportCode } = await import("@bms-carvolf/core/features/platform/support/code");
    const { issueSupportCodeAction } = await import("@bms-carvolf/core/features/settings/support-code-actions");
    const issue = () => db.transaction((tx) => issueSupportCode(tx, id, adminId));
    const open = (code: string) => openGarageAsSupport(id, { reason: "Owner asked for help with job cards", code });
    const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    session.user = { id: adminId, name: "CarVolf Admin", email: `${adminId}@example.test` };
    await db.update(schema.supportAccessCode).set({ revokedAt: new Date() }).where(eq(schema.supportAccessCode.garageId, id));

    // No code issued: refused, and the code field is required.
    expect(await openGarageAsSupport(id, { reason: "Owner asked for help with job cards", code: "" })).toMatchObject({ ok: false, fieldErrors: { code: [expect.stringMatching(/6-digit/)] } });
    expect(await open("123456")).toMatchObject({ ok: false, message: expect.stringMatching(/no support code/) });

    // Only an HMAC is stored, never the code.
    const a = await issue();
    const [stored] = await db.select().from(schema.supportAccessCode).where(eq(schema.supportAccessCode.id, a.id));
    expect(stored!.codeHash).not.toContain(a.code);

    // A new code stops the earlier one working.
    const b = await issue();
    expect(b.revoked).toBe(1);
    // The old code is just a wrong try against the live one.
    const tried = a.code !== b.code ? 1 : 0;
    if (tried) expect(await open(a.code)).toMatchObject({ ok: false, message: expect.stringMatching(/wrong/) });

    // Wrong codes count; the fifth locks the code, even the right one then fails.
    for (let i = tried; i < 4; i++) expect(await open(wrong(b.code))).toMatchObject({ ok: false, message: expect.stringMatching(/wrong/) });
    expect(await open(wrong(b.code))).toMatchObject({ ok: false, message: expect.stringMatching(/locked/) });
    expect(await open(b.code)).toMatchObject({ ok: false, message: expect.stringMatching(/Too many wrong codes/) });
    expect(jar.has(SUPPORT_COOKIE)).toBe(false);

    // Expired codes open nothing (database clock).
    const c = await issue();
    await db.update(schema.supportAccessCode).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.supportAccessCode.id, c.id));
    expect(await open(c.code)).toMatchObject({ ok: false, message: expect.stringMatching(/expired/) });

    // The right code opens the garage once, and is linked to the grant.
    const d = await issue();
    expect(await open(d.code)).toMatchObject({ ok: true });
    const grantId = jar.get(SUPPORT_COOKIE)!;
    const [used] = await db.select().from(schema.supportAccessCode).where(eq(schema.supportAccessCode.id, d.id));
    expect(used).toMatchObject({ usedByUserId: adminId, supportGrantId: grantId });
    expect(used!.usedAt).not.toBeNull();

    // Inside support mode, support can't issue themselves the next code.
    expect((await getContext())?.support).toBe(true);
    expect(await issueSupportCodeAction()).toMatchObject({ ok: false, message: expect.stringMatching(/garage's own admin/) });
    await exitGarageSupport();
    expect(await open(d.code)).toMatchObject({ ok: false, message: expect.stringMatching(/no support code/) });

    const trail = await db.select({ event: schema.securityEvent.event, detail: schema.securityEvent.detail }).from(schema.securityEvent).where(eq(schema.securityEvent.userId, adminId));
    const failures = trail.filter((e) => e.event === "support_code_failed").map((e) => (e.detail as { reason: string }).reason);
    expect(failures).toEqual(expect.arrayContaining(["none", "wrong", "locked", "expired"]));
    session.user = null;
    jar.clear();
  });

  it("leaves unticked service categories out of a new garage, and the Service Master sync keeps them out", async () => {
    const sync = await import("@bms-carvolf/core/features/platform/masters/garage-sync");
    const [p] = await db
      .insert(schema.plan)
      .values({ code: `pg-cat-${stamp}`, name: "Test Categories", priceMonthly: 999_00, priceYearly: 830_00, maxBranches: 1, maxStaff: 3, maxVehiclesPerMonth: 100, trialDays: 0, isPublic: false })
      .returning();
    const cats = await db
      .insert(schema.serviceCategory)
      .values([{ name: `Test Mechanical ${stamp}` }, { name: `Test Detailing ${stamp}` }])
      .returning();
    const [mech, detail] = [cats[0]!, cats[1]!];
    const svc = await db
      .insert(schema.serviceMaster)
      .values([
        { categoryId: mech.id, name: "Clutch Overhaul", defaultPrice: 6500_00, defaultMinutes: 360 },
        { categoryId: detail.id, name: "Interior Deep Clean", defaultPrice: 1800_00, defaultMinutes: 180 },
      ])
      .returning();
    await db.insert(schema.planService).values(svc.map((x) => ({ planId: p!.id, serviceId: x.id })));
    const firstNew = garageIds.length;
    try {
      const base = input({ owner: "cats" });
      const catalogueOf = async (garageId: string) =>
        (await db.select({ name: schema.garageService.name, active: schema.garageService.isActive }).from(schema.garageService).where(eq(schema.garageService.garageId, garageId)))
          .map((x) => `${x.name}:${x.active}`)
          .sort();

      // A category the plan doesn't offer, or none at all, is refused.
      const foreign = await create({ ...base, plan: { ...base.plan, planId: p!.id, startTrial: false, categoryIds: [categoryId] } });
      expect(foreign).toMatchObject({ ok: false, fieldErrors: { "plan.categoryIds": [expect.stringMatching(/aren't offered/)] } });
      const none = await create({ ...base, plan: { ...base.plan, planId: p!.id, startTrial: false, categoryIds: [] } });
      expect(none).toMatchObject({ ok: false, fieldErrors: { "plan.categoryIds": [expect.stringMatching(/at least one/)] } });

      const r = await create({ ...base, plan: { ...base.plan, planId: p!.id, startTrial: false, categoryIds: [mech.id] } });
      if (!r.ok) throw new Error(JSON.stringify(r));
      const { garageId } = r.result;
      expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:true"]);
      expect(await db.select({ c: schema.garageServiceCategoryExclusion.categoryId }).from(schema.garageServiceCategoryExclusion).where(eq(schema.garageServiceCategoryExclusion.garageId, garageId))).toEqual([{ c: detail.id }]);

      // Saving a service, a plan's list or the garage's plan must not bring the category back.
      const [later] = await db.insert(schema.serviceMaster).values({ categoryId: detail.id, name: "Paint Protection", defaultPrice: 9000_00, defaultMinutes: 480 }).returning();
      await db.insert(schema.planService).values({ planId: p!.id, serviceId: later!.id });
      await db.transaction(async (tx) => {
        await sync.syncAllGarageCopies(tx as never);
        await sync.syncGarageServices(tx as never, garageId);
      });
      expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:true"]);

      // Services tab → Edit Categories: re-ticking brings the category's services in; unticking
      // switches the garage's copies off without deleting them. Each change is in the history.
      await db.transaction((tx) => service.setGarageServiceCategories(tx as never, ctx, garageId, [mech.id, detail.id, categoryId]));
      expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:true", "Interior Deep Clean:true", "Paint Protection:true"]);
      await expect(db.transaction((tx) => service.setGarageServiceCategories(tx as never, ctx, garageId, [mech.id, detail.id, categoryId]))).rejects.toThrow(/Nothing changed/);
      const allIds = (await db.select({ id: schema.serviceCategory.id }).from(schema.serviceCategory)).map((c) => c.id);
      await db.transaction((tx) => service.setGarageServiceCategories(tx as never, ctx, garageId, allIds.filter((cid) => cid !== mech.id)));
      expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:false", "Interior Deep Clean:true", "Paint Protection:true"]);
      await db.transaction((tx) => sync.syncAllGarageCopies(tx as never));
      expect(await catalogueOf(garageId)).toEqual(["Clutch Overhaul:false", "Interior Deep Clean:true", "Paint Protection:true"]);
      await expect(db.transaction((tx) => service.setGarageServiceCategories(tx as never, ctx, garageId, [randomUUID()]))).rejects.toThrow(/no longer exist/);
      const history = await db
        .select({ summary: schema.activityLog.summary })
        .from(schema.activityLog)
        .where(and(eq(schema.activityLog.garageId, garageId), like(schema.activityLog.summary, "Service categories:%")));
      expect(history.map((h) => h.summary)).toEqual(expect.arrayContaining([expect.stringContaining(`removed ${mech.name}`)]));

      // A garage created with every category ticked still gets everything.
      const all = await create({ ...input({ owner: "cats-all" }), plan: { ...base.plan, planId: p!.id, startTrial: false } });
      if (!all.ok) throw new Error(JSON.stringify(all));
      expect(await catalogueOf(all.result.garageId)).toEqual(["Clutch Overhaul:true", "Interior Deep Clean:true", "Paint Protection:true"]);
    } finally {
      const mine = garageIds.splice(firstNew);
      if (mine.length) await db.delete(schema.garage).where(inArray(schema.garage.id, mine));
      await db.delete(schema.plan).where(eq(schema.plan.id, p!.id));
      await db.delete(schema.serviceMaster).where(inArray(schema.serviceMaster.categoryId, [mech.id, detail.id]));
      await db.delete(schema.serviceCategory).where(inArray(schema.serviceCategory.id, [mech.id, detail.id]));
    }
  });

  it("edits a team member from the console, including the sign-in email, and keeps one working Garage Admin", async () => {
    const r = await create(input({ owner: "member", members: [{ name: "Ravi Kumar", email: "", phone: "", roleKey: "technician" }] }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    const id = r.result.garageId;
    const team = await db
      .select({ id: schema.staff.id, userId: schema.staff.userId, roleId: schema.staff.roleId, code: schema.staff.employeeCode })
      .from(schema.staff)
      .where(eq(schema.staff.garageId, id))
      .orderBy(schema.staff.employeeCode);
    const owner = team[0]!;
    const ravi = team[1]!;
    // The owner needs a password to count as a working Garage Admin.
    await db.insert(schema.account).values({ id: `acc-${stamp}`, accountId: owner.userId!, providerId: "credential", userId: owner.userId!, password: "x" });
    const { garageMemberSchema } = await import("@bms-carvolf/core/features/platform/garages/schemas");
    const [technician] = await db.select({ id: schema.role.id }).from(schema.role).where(and(eq(schema.role.garageId, id), eq(schema.role.key, "technician")));
    const values = (over: Record<string, string> = {}) =>
      garageMemberSchema.parse({ name: "Mahesh Sharma", phone: "98290 12345", email: `owner2@${emailDomain}`, roleId: owner.roleId!, status: "active", ...over });

    await db.transaction((tx) => service.updateGarageMember(tx, ctx, id, owner.id, values({ name: "Mahesh K Sharma" })));
    const [u] = await db.select().from(schema.user).where(eq(schema.user.id, owner.userId!));
    expect(u).toMatchObject({ email: `owner2@${emailDomain}`, name: "Mahesh K Sharma" });
    const [st] = await db.select().from(schema.staff).where(eq(schema.staff.id, owner.id));
    expect(st!.email).toBe(`owner2@${emailDomain}`);

    await expect(db.transaction((tx) => service.updateGarageMember(tx, ctx, id, owner.id, values({ name: "Mahesh K Sharma", email: `${adminId}@example.test` })))).rejects.toMatchObject({
      fieldErrors: { email: [expect.stringMatching(/Another login/)] },
    });
    await expect(db.transaction((tx) => service.updateGarageMember(tx, ctx, id, owner.id, values({ name: "Mahesh K Sharma", roleId: technician!.id })))).rejects.toThrow(/At least one active Garage Admin/);
    await expect(db.transaction((tx) => service.updateGarageMember(tx, ctx, id, owner.id, values({ name: "Mahesh K Sharma" })))).rejects.toThrow(/Nothing changed/);

    await db.transaction((tx) => service.updateGarageMember(tx, ctx, id, ravi.id, values({ name: "Ravi Kumar", phone: "98111 22233", email: "", roleId: technician!.id, status: "disabled" })));
    const [rv] = await db.select({ status: schema.staff.status, phone: schema.staff.phone }).from(schema.staff).where(eq(schema.staff.id, ravi.id));
    expect(rv).toMatchObject({ status: "disabled", phone: "+919811122233" });
  });

  it("edits a branch's details from the console and checks the GSTIN against the state", async () => {
    const id = garageIds[garageIds.length - 1]!;
    const [b] = await db.select().from(schema.branch).where(eq(schema.branch.garageId, id));
    const { garageBranchSchema } = await import("@bms-carvolf/core/features/platform/garages/schemas");
    const values = (over: Record<string, string> = {}) =>
      garageBranchSchema.parse({ name: "Main Branch · Malviya Nagar", phone: "0141 2345678", email: "", gstin: "", addressLine1: "Plot 22, Malviya Nagar", addressLine2: "", stateId, cityId: "", pincode: "302017", ...over });
    await db.transaction((tx) => service.updateGarageBranch(tx, ctx, id, b!.id, values()));
    const [after] = await db.select().from(schema.branch).where(eq(schema.branch.id, b!.id));
    expect(after).toMatchObject({ name: "Main Branch · Malviya Nagar", addressLine1: "Plot 22, Malviya Nagar", pincode: "302017", gstin: null });
    const otherState = gstCode === "27" ? "29" : "27";
    await expect(db.transaction((tx) => service.updateGarageBranch(tx, ctx, id, b!.id, values({ gstin: validGstin(otherState) })))).rejects.toMatchObject({
      fieldErrors: { gstin: [expect.stringMatching(/another state/)] },
    });
  });
});
