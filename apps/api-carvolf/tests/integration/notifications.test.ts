import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import { QC_SECTIONS } from "@bms-carvolf/core/config/checklists";
import { enabledModules, sanitizePermissions, type Access } from "@bms-carvolf/authorization/access";
import { ALERT_EVENTS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { adjustStock, receiveStock, releaseStock, reserveStock } from "@bms-carvolf/core/server/inventory/stock";
import { checkInVehicle, returnWithoutRepair, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { createEstimate, sendEstimate } from "@bms-carvolf/core/features/estimates/service";
import { createWorkOrder } from "@bms-carvolf/core/features/job-sheets/service";
import { completeWork, setTaskStatus, startWorkOrder } from "@bms-carvolf/core/features/job-sheets/workflow";
import { submitQcCheck } from "@bms-carvolf/core/features/qc/service";
import { issueInvoice, todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { recordPayment } from "@bms-carvolf/core/features/payments/service";
import { notify } from "@bms-carvolf/core/features/notifications/notify";

const url = process.env.TEST_DATABASE_URL;

// The bell's actions and GET routes resolve the person from the session; the test decides who is signed in.
const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    requireGarage: async () => {
      if (!auth.ctx) throw new Error("NEXT_REDIRECT");
      return auth.ctx;
    },
    assertCan: async () => {
      if (!auth.ctx) throw new ForbiddenError();
      return auth.ctx;
    },
    assertGarage: async () => {
      if (!auth.ctx) throw new ForbiddenError();
      return auth.ctx;
    },
  };
});

/*
 * System roles that garages onboarded before 16 Dec 2026 still have (they are no longer defaults),
 * with the rights they were created with. Routing depends only on rights, not on the role key.
 */
const VCE = ["view", "create", "edit"];
const LEGACY_ROLES = [
  {
    key: "service_advisor",
    name: "Service Advisor",
    permissions: {
      ...Object.fromEntries(["check_in", "inspections", "estimates", "rwr", "vehicles", "customers", "appointments", "pick_drop", "leads"].map((m) => [m, VCE])),
      ...Object.fromEntries(["dashboard", "completed", "invoices", "inventory", "reports"].map((m) => [m, ["view"]])),
      job_sheets: ["view", "create"],
      delivery: VCE,
      payments: ["view", "create"],
    },
  },
  { key: "qc_inspector", name: "QC Inspector", permissions: { qc: VCE, job_sheets: ["view"], vehicles: ["view"], inspections: ["view"] } },
  {
    key: "accountant",
    name: "Accountant",
    permissions: {
      invoices: ["view", "create", "edit", "delete", "export"],
      payments: ["view", "create", "edit", "delete", "export"],
      ...Object.fromEntries(["reports", "documents", "attendance"].map((m) => [m, ["view", "export"]])),
      ...Object.fromEntries(["dashboard", "customers", "completed", "inventory", "settings"].map((m) => [m, ["view"]])),
    },
  },
];

const PLAN_MODULES = ["check_in", "estimates", "job_sheets", "qc", "delivery", "rwr", "invoices", "payments", "inventory", "customers", "vehicles"];

describe.skipIf(!url)("notifications (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const uid = (name: string) => `ntf-${stamp}-${name}`;
  const people = ["actor", "admin", "adv3", "adv2", "tech", "qc", "acct", "gone"] as const;
  type Person = (typeof people)[number];
  let garageId = "";
  let planId = "";
  let b1 = "";
  let b2 = "";
  let customerId = "";
  let ctx: ServiceActor;
  const roleIds: Record<string, string> = {};
  let vehicleSeq = 0;

  /** The bell's request, as the web app forwards it (the handlers read the session from next/headers). */
  const bell = (path: string) => new Request(`http://localhost:6003${path}`);
  let actions: typeof import("@bms-carvolf/core/features/notifications/actions");
  type Feed = import("@bms-carvolf/core/features/notifications/bell").BellFeed;
  const getFeed = async (): Promise<Feed> => (await (await import("@/app/api/notifications/feed/route")).GET(bell("/api/notifications/feed"))).json();
  const getUnread = async (): Promise<number> => ((await (await (await import("@/app/api/notifications/route")).GET(bell("/api/notifications"))).json()) as { unread: number }).unread;
  let alerts: typeof import("@bms-carvolf/core/features/notifications/alerts");

  const accessOf = (roleKey: string): Access => ({
    modules: enabledModules(PLAN_MODULES),
    permissions: sanitizePermissions(ROLE_TEMPLATES.find((r) => r.key === roleKey)!.permissions),
  });

  /** Notifications of a type, as "person" names, sorted. */
  async function recipients(type: string, entityId?: string) {
    const rows = await db
      .select({ userId: schema.notification.userId })
      .from(schema.notification)
      .where(and(eq(schema.notification.garageId, garageId), eq(schema.notification.type, type), entityId ? eq(schema.notification.entityId, entityId) : undefined));
    return rows.map((r) => r.userId.replace(`ntf-${stamp}-`, "")).sort();
  }

  async function setPush(overrides: Partial<Record<string, boolean>> = {}) {
    const events = Object.fromEntries(ALERT_EVENTS.map((e) => [e, { email: false, whatsapp: false, sms: false, push: overrides[e] ?? true }]));
    const value = { events, quietHours: { enabled: false, from: "22:00", to: "07:00" } };
    await db
      .insert(schema.garageSetting)
      .values({ garageId, key: "alerts", value })
      .onConflictDoUpdate({ target: [schema.garageSetting.garageId, schema.garageSetting.key], set: { value } });
  }

  async function checkIn(branchId = b1) {
    vehicleSeq++;
    const reg = `MH-12-NT-${4000 + vehicleSeq}`;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: reg.replace(/\W/g, ""), qrToken: `qr-ntf-${stamp}-${vehicleSeq}` })
      .returning();
    return db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }));
  }

  async function addPart(partNumber: string, reorderLevel: string | null) {
    const [p] = await db.insert(schema.part).values({ garageId, partNumber, name: `Brake pads ${partNumber}`, sellingPrice: 1450_00, reorderLevel }).returning();
    return p!.id;
  }

  beforeAll(async () => {
    actions = await import("@bms-carvolf/core/features/notifications/actions");
    alerts = await import("@bms-carvolf/core/features/notifications/alerts");
    await db.insert(schema.user).values(people.map((p) => ({ id: uid(p), name: p, email: `${uid(p)}@example.test` })));
    const [pl] = await db.insert(schema.plan).values({ code: `ntf-${stamp}`, name: "Test Plan", maxBranches: 2, maxStaff: 20, isPublic: false }).returning();
    planId = pl!.id;
    await db.insert(schema.planModule).values(PLAN_MODULES.map((moduleKey) => ({ planId, moduleKey })));
    const [g] = await db.insert(schema.garage).values({ code: `NTF${stamp}`, name: "Notify Test Garage" }).returning();
    garageId = g!.id;
    // Low-stock alerts need counted stock (the Track Inventory switch (Settings → Sync With CarVolf) on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const now = new Date();
    await db.insert(schema.garageSubscription).values({ garageId, planId, status: "active", currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 30 * 864e5) });
    // Check-In and QC are optional steps (Settings → Workflow); this garage uses both.
    await db.insert(schema.garageSetting).values({ garageId, key: "workflow", value: { check_in: true, inspections: true, qc: true } });
    const [x, y] = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "B1", name: "Baner" },
        { garageId, code: "B2", name: "Wakad" },
      ])
      .returning();
    b1 = x!.id;
    b2 = y!.id;
    const roles = await db
      .insert(schema.role)
      .values([...ROLE_TEMPLATES, ...LEGACY_ROLES].map((t) => ({ garageId, key: t.key, name: t.name, isSystem: true, permissions: t.permissions as Record<string, string[]> })))
      .returning();
    for (const r of roles) roleIds[r.key] = r.id;

    const spec: Record<Person, { role: string; branches: string[]; status?: "disabled" }> = {
      actor: { role: "service_advisor", branches: [] },
      admin: { role: "garage_admin", branches: [b2] },
      adv3: { role: "service_advisor", branches: [] },
      adv2: { role: "service_advisor", branches: [b2] },
      tech: { role: "technician", branches: [b1] },
      qc: { role: "qc_inspector", branches: [b1] },
      acct: { role: "accountant", branches: [] },
      gone: { role: "qc_inspector", branches: [], status: "disabled" },
    };
    let n = 0;
    let actorStaffId = "";
    for (const p of people) {
      const s = spec[p];
      const [row] = await db
        .insert(schema.staff)
        .values({ garageId, userId: uid(p), roleId: roleIds[s.role], employeeCode: `EMP-${++n}`, name: p, status: s.status ?? "active" })
        .returning();
      if (p === "actor") actorStaffId = row!.id;
      if (s.branches.length) await db.insert(schema.staffBranch).values(s.branches.map((branchId) => ({ staffId: row!.id, branchId })));
    }
    // Staff without a login never receive anything.
    await db.insert(schema.staff).values({ garageId, roleId: roleIds.qc_inspector, employeeCode: "EMP-99", name: "Helper" });

    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Priya Kulkarni", phone: "+919822012345" }).returning();
    customerId = c!.id;
    ctx = {
      user: { id: uid("actor"), name: "actor", email: `${uid("actor")}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: actorStaffId, name: "actor", roleKey: "service_advisor", roleName: "Service Advisor" },
    };
    await setPush();
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.payment).where(eq(schema.payment.garageId, garageId));
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    if (planId) await db.delete(schema.plan).where(eq(schema.plan.id, planId));
    for (const p of people) await db.delete(schema.user).where(eq(schema.user.id, uid(p)));
    await pool.end();
  });

  it("check-in notifies check-in viewers of the branch, never the actor, inactive or login-less staff", async () => {
    const j = await checkIn(b1);
    // adv2 and qc can't see b1 / check-in; admin sees every branch; actor is skipped.
    expect(await recipients("vehicle_checked_in", j.id)).toEqual(["admin", "adv3"]);
    const j2 = await checkIn(b2);
    expect(await recipients("vehicle_checked_in", j2.id)).toEqual(["admin", "adv2", "adv3"]);
    const [row] = await db.select().from(schema.notification).where(eq(schema.notification.entityId, j.id)).limit(1);
    expect(row).toMatchObject({ entityType: "job", severity: "info", readAt: null });
    expect(row!.title).toContain("checked in");
  });

  it("writes nothing when the garage turns push off for the event", async () => {
    await setPush({ vehicle_checked_in: false });
    const j = await checkIn(b1);
    expect(await recipients("vehicle_checked_in", j.id)).toEqual([]);
    await setPush();
  });

  it("estimate sent, work complete, QC pass, invoice issued and payment recorded each notify their module", async () => {
    const j = await checkIn(b1);
    const e = await db.transaction((tx) =>
      createEstimate(tx, ctx, j.id, {
        lines: [{ kind: "labour", garageServiceId: null, partId: null, description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800, minutes: 60 }],
        discountMode: "amount",
        discountValue: "",
        withGst: true,
        notes: null,
      }),
    );
    await db.transaction((tx) => sendEstimate(tx, ctx, e.id));
    expect(await recipients("estimate_sent", e.id)).toEqual(["admin", "adv3"]);

    const wo = await db.transaction((tx) =>
      createWorkOrder(tx, ctx, {
        jobId: j.id,
        source: "manual",
        tasks: [{ title: "Brake service" }],
        lines: [{ kind: "labour", description: "Brake service labour", quantity: "1", unitPrice: 600_00, taxRate: 1800 }],
      }),
    );
    await db.transaction((tx) => startWorkOrder(tx, ctx, wo.id));
    const tasks = await db.select().from(schema.workOrderTask).where(eq(schema.workOrderTask.workOrderId, wo.id)).orderBy(asc(schema.workOrderTask.sortOrder));
    for (const t of tasks) await db.transaction((tx) => setTaskStatus(tx, ctx, wo.id, t.id, "done"));
    await db.transaction((tx) => completeWork(tx, ctx, wo.id));
    expect(await recipients("sent_to_qc", wo.id)).toEqual(["admin", "qc"]);

    const items = QC_SECTIONS.flatMap((s) => s.items.map((item) => ({ section: s.key, item, passed: true })));
    const qc = await db.transaction((tx) => submitQcCheck(tx, ctx, { workOrderId: wo.id, inspectorStaffId: null, items }));
    expect(await recipients("vehicle_ready", j.id)).toEqual(["admin", "adv3"]);

    await db.transaction((tx) => issueInvoice(tx, ctx, qc.invoiceId!));
    expect(await recipients("invoice_raised", qc.invoiceId!)).toEqual(["acct", "admin", "adv3"]);

    const [inv] = await db.select().from(schema.invoice).where(eq(schema.invoice.id, qc.invoiceId!));
    const p = await db.transaction((tx) =>
      recordPayment(tx, ctx, { customerId, method: "upi", amount: inv!.total, allocations: [{ invoiceId: inv!.id, amount: inv!.total }] }),
    );
    expect(await recipients("payment_received", p.id)).toEqual(["acct", "admin", "adv3"]);
  });

  it("RWR notifies RWR viewers with warning severity", async () => {
    const j = await checkIn(b1);
    await db.transaction((tx) => returnWithoutRepair(tx, ctx, j.id, { reason: "cost_too_high" }));
    expect(await recipients("rwr", j.id)).toEqual(["admin", "adv3"]);
    const [row] = await db.select().from(schema.notification).where(and(eq(schema.notification.type, "rwr"), eq(schema.notification.entityId, j.id))).limit(1);
    expect(row!.severity).toBe("warning");
  });

  it("low stock fires only when available crosses the reorder level", async () => {
    const partId = await addPart("BP-LOW", "5");
    const s = { garageId, branchId: b1, partId, userId: uid("actor") };
    const count = async () => (await recipients("low_stock", partId)).filter((u) => u === "admin").length;
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "7", reason: "opening" }));
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "-1", reason: "damaged" })); // 6
    expect(await count()).toBe(0);
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "-1", reason: "damaged" })); // 5: crossed
    expect(await count()).toBe(1);
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "-1", reason: "damaged" })); // 4: already low
    expect(await count()).toBe(1);
    await db.transaction((tx) => receiveStock(tx, s, { quantity: "10", purchaseOrderLineId: "01a1d566-0000-7000-8000-000000000000" })); // 14
    expect(await count()).toBe(1);
    await db.transaction((tx) => reserveStock(tx, s, "10")); // available 4: crossed again
    expect(await count()).toBe(2);
    await db.transaction((tx) => releaseStock(tx, s, "10"));
    // Inventory viewers of b1 (tech is b1-only); qc has no inventory right; the actor is skipped.
    expect([...new Set(await recipients("low_stock", partId))]).toEqual(["acct", "admin", "adv3", "tech"]);
    const [row] = await db.select().from(schema.notification).where(eq(schema.notification.entityId, partId)).limit(1);
    expect(row).toMatchObject({ entityType: "part", severity: "warning" });
  });

  it("notify keeps the module gate: a module off for the garage notifies nobody", async () => {
    await db.insert(schema.garageModuleOverride).values({ garageId, moduleKey: "qc", enabled: false });
    const n = await db.transaction((tx) => notify(tx, ctx, { event: "sent_to_qc", module: "qc", title: "Test" }));
    expect(n).toBe(0);
    await db.delete(schema.garageModuleOverride).where(eq(schema.garageModuleOverride.garageId, garageId));
  });

  it("derived alerts appear for viewers of the module and clear with the condition", async () => {
    const admin = { garageId, branchId: b1, access: accessOf("garage_admin") };
    const keys = async (scope = admin) => (await alerts.loadBusinessAlerts(scope, db)).map((a) => a.key).sort();

    // Low stock: a part at its reorder level at b1.
    const partId = await addPart("BP-ALERT", "3");
    const s = { garageId, branchId: b1, partId, userId: uid("actor") };
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "2", reason: "opening" }));
    const low = (await alerts.loadBusinessAlerts(admin, db)).find((a) => a.key === "low_stock")!;
    expect(low.items.map((i) => i.id)).toContain(partId);
    expect(low.href).toBe("/inventory/parts?stock=low_stock");

    // Overdue 30+: an issued invoice due 40 days ago with money owed.
    const [draft] = await db.insert(schema.invoice).values({ garageId, branchId: b1, customerId, customerName: "Priya Kulkarni", taxableAmount: 1000_00, subtotal: 1000_00, total: 1000_00 }).returning();
    await db.insert(schema.invoiceLine).values({ invoiceId: draft!.id, kind: "labour", description: "Labour", unitPrice: 1000_00, taxableAmount: 1000_00, total: 1000_00 });
    await db.transaction((tx) => issueInvoice(tx, ctx, draft!.id));
    const due = new Date(`${todayIST()}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() - 40);
    await db.update(schema.invoice).set({ dueDate: due.toISOString().slice(0, 10) }).where(eq(schema.invoice.id, draft!.id));
    const overdue = (await alerts.loadBusinessAlerts(admin, db)).find((a) => a.key === "overdue_invoices")!;
    expect(overdue).toMatchObject({ severity: "warning", href: "/payments/outstanding" });
    expect(overdue.body).toContain("1,000.00");

    // Awaiting parts: a job card at b1 waiting for parts.
    const j = await checkIn(b1);
    const wo = await db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: j.id, source: "manual", tasks: [{ title: "Clutch" }], lines: [] }));
    await db.update(schema.workOrder).set({ status: "awaiting_parts" }).where(eq(schema.workOrder.id, wo.id));

    // Plan limit: 2 of 2 branches.
    expect(await keys()).toEqual(["awaiting_parts", "branch_limit", "low_stock", "overdue_invoices"]);

    // Only modules the person can view: technicians see stock and job cards, not money or plan limits.
    expect(await keys({ ...admin, access: accessOf("technician") })).toEqual(["awaiting_parts", "low_stock"]);
    // Branch scope: b2 has no overdue invoices or parts waits (its parts are unstocked, so low).
    expect(await keys({ ...admin, branchId: b2 })).toEqual(["branch_limit", "low_stock"]);

    // Each clears when its condition does.
    await db.transaction((tx) => adjustStock(tx, s, { quantity: "5", reason: "purchase_receipt" }));
    await db.transaction((tx) => recordPayment(tx, ctx, { customerId, method: "cash", amount: 1000_00, allocations: [{ invoiceId: draft!.id, amount: 1000_00 }] }));
    await db.update(schema.workOrder).set({ status: "in_progress" }).where(eq(schema.workOrder.id, wo.id));
    await db.update(schema.plan).set({ maxBranches: 3 }).where(eq(schema.plan.id, planId));
    const after = await alerts.loadBusinessAlerts(admin, db);
    expect(after.map((a) => a.key)).not.toContain("overdue_invoices");
    expect(after.map((a) => a.key)).not.toContain("awaiting_parts");
    expect(after.map((a) => a.key)).not.toContain("branch_limit");
    expect(after.find((a) => a.key === "low_stock")?.items.map((i) => i.id) ?? []).not.toContain(partId);
  });

  it("mark read and mark all read touch only the signed-in person's feed", async () => {
    const asUser = (p: Person, roleKey: string) => {
      auth.ctx = { ...ctx, user: { id: uid(p), name: p, email: `${uid(p)}@example.test` }, branch: { id: b1, name: "Baner", code: "B1" }, access: accessOf(roleKey) };
    };
    const unreadOf = async (p: Person) =>
      (await db.select({ id: schema.notification.id, readAt: schema.notification.readAt }).from(schema.notification).where(eq(schema.notification.userId, uid(p)))).filter((r) => !r.readAt).length;

    asUser("admin", "garage_admin");
    const feed = await getFeed();
    expect(feed.items.length).toBeGreaterThan(0);
    expect(feed.items.length).toBeLessThanOrEqual(30);
    expect(feed.unread).toBe(await unreadOf("admin"));
    const checkInItem = feed.items.find((i) => i.type === "vehicle_checked_in")!;
    expect(checkInItem.href).toMatch(/^\/check-in\?job=/);
    expect(Array.isArray(feed.alerts)).toBe(true);

    // Someone else's id is ignored.
    const [advItem] = await db.select({ id: schema.notification.id }).from(schema.notification).where(eq(schema.notification.userId, uid("adv3"))).limit(1);
    const adv3Before = await unreadOf("adv3");
    await actions.markNotificationReadAction(advItem!.id);
    expect(await unreadOf("adv3")).toBe(adv3Before);

    const r = await actions.markNotificationReadAction(checkInItem.id);
    expect(r).toMatchObject({ ok: true, data: { unread: feed.unread - 1 } });
    expect(await getUnread()).toBe(feed.unread - 1);

    await actions.markAllNotificationsReadAction();
    expect(await unreadOf("admin")).toBe(0);
    expect(await unreadOf("adv3")).toBe(adv3Before);
    expect(await unreadOf("acct")).toBeGreaterThan(0);

    // A technician's feed links only to screens they can open.
    asUser("tech", "technician");
    const techFeed = await getFeed();
    expect(techFeed.items.every((i) => i.type === "low_stock")).toBe(true);
    expect(techFeed.items[0]!.href).toMatch(/^\/inventory\/parts\//);
    auth.ctx = null;
    // Signed out: the routes refuse instead of redirecting.
    const res = await (await import("@/app/api/notifications/route")).GET(bell("/api/notifications"));
    expect(res.status).toBe(403);
  });
});
