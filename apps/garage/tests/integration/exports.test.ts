import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, like } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/*
 * CSV exports: the shared helper (403, 429, audit entry, formula escaping) and each list export
 * added in Tl6 (filters apply; garage B never sees garage A's rows).
 */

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
    requireModule: async () => {
      throw new Error("export routes pass their own context; requireModule must not run");
    },
  };
});

const lines = async (res: Response) => (await res.text()).replace(/^﻿/, "").trim().split("\r\n");

describe.skipIf(!url)("CSV exports (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userPrefix = `exp-${stamp}`;

  type Seeded = {
    tag: string;
    ctx: Record<string, unknown>;
    garageId: string;
  };
  const garages: Seeded[] = [];

  async function seedGarage(tag: "A" | "B"): Promise<Seeded> {
    const code = `EXP${tag}${stamp}`;
    const userId = `${userPrefix}-${tag}`;
    await db.insert(schema.user).values({ id: userId, name: `Manager ${tag}`, email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code, name: `Export Garage ${tag}` }).returning();
    const garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "BNR", name: "Baner" }).returning();
    const [me] = await db.insert(schema.staff).values({ garageId, userId, employeeCode: `EMP-${tag}1`, name: `Manager ${tag}`, phone: "+919829012345" }).returning();
    await db.insert(schema.staff).values({ garageId, employeeCode: `EMP-${tag}2`, name: `Former Fitter ${tag}`, status: "disabled" });

    const [c1] = await db.insert(schema.customer).values({ garageId, code: `CU-${tag}1`, name: `Ravi Sharma ${tag}`, phone: "+919829011111" }).returning();
    const [c2] = await db.insert(schema.customer).values({ garageId, code: `CU-${tag}2`, name: `Pune Fleet ${tag}`, type: "fleet", phone: "+919829022222" }).returning();
    const [v1] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c1!.id, make: "Maruti", model: "Swift VXi", fuel: "petrol", registrationNo: `MH 12 ${tag}A 1001`, registrationKey: `MH12${tag}A1001`, qrToken: `qr-exp-${stamp}-${tag}1` })
      .returning();
    const [v2] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c2!.id, make: "Tata", model: "Nexon", fuel: "diesel", registrationNo: `MH 12 ${tag}B 2002`, registrationKey: `MH12${tag}B2002`, qrToken: `qr-exp-${stamp}-${tag}2` })
      .returning();

    const [j1] = await db
      .insert(schema.job)
      .values({ garageId, branchId: b!.id, jobNumber: `JOB${tag}${stamp}1`, customerId: c1!.id, vehicleId: v1!.id, stage: "ready_for_delivery" })
      .returning();
    const [j2] = await db
      .insert(schema.job)
      .values({ garageId, branchId: b!.id, jobNumber: `JOB${tag}${stamp}2`, customerId: c2!.id, vehicleId: v2!.id, stage: "delivered", closedAt: new Date() })
      .returning();
    await db.insert(schema.delivery).values({ garageId, jobId: j2!.id, status: "delivered", deliveredAt: new Date() });

    await db.insert(schema.estimate).values([
      { garageId, jobId: j1!.id, number: `EST-${tag}1`, status: "approved", total: 4500_00 },
      { garageId, jobId: j2!.id, number: `EST-${tag}2`, status: "draft", total: 1200_00 },
    ]);
    await db.insert(schema.invoice).values([
      {
        garageId,
        branchId: b!.id,
        jobId: j1!.id,
        customerId: c1!.id,
        vehicleId: v1!.id,
        customerName: `Ravi Sharma ${tag}`,
        number: `INV-${tag}1`,
        status: "issued",
        paymentStatus: "paid",
        total: 4500_00,
        subtotal: 4500_00,
        taxableAmount: 4500_00,
        amountPaid: 4500_00,
        issuedAt: new Date(),
      },
      { garageId, branchId: b!.id, jobId: j2!.id, customerId: c2!.id, vehicleId: v2!.id, customerName: `Pune Fleet ${tag}`, status: "draft", total: 1200_00 },
    ]);

    const [w1] = await db.insert(schema.workOrder).values({ garageId, jobId: j1!.id, number: `WO-${tag}1`, status: "awaiting_qc", estimatedTotal: 4500_00, engineerStaffId: me!.id }).returning();
    const [w2] = await db.insert(schema.workOrder).values({ garageId, jobId: j2!.id, number: `WO-${tag}2`, status: "delivered", estimatedTotal: 1200_00 }).returning();
    await db.insert(schema.qcCheck).values([
      { garageId, workOrderId: w1!.id, result: "pass", score: 100, checkedAt: new Date() },
      { garageId, workOrderId: w2!.id, result: "fail", score: 60, checkedAt: new Date() },
    ]);

    const [s1] = await db
      .insert(schema.supplier)
      .values({ garageId, name: `Bosch Distributors ${tag}`, phone: "+919822033333", gstin: "27ABCDE1234F1Z5", bankDetails: { accountNumber: `5010022${tag}884411`, ifsc: "HDFC0001234" } })
      .returning();
    const [s2] = await db.insert(schema.supplier).values({ garageId, name: `Old Vendor ${tag}`, isActive: false }).returning();
    await db.insert(schema.purchaseOrder).values([
      { garageId, branchId: b!.id, supplierId: s1!.id, number: `PO-${tag}1`, status: "pending", total: 8800_00 },
      { garageId, branchId: b!.id, supplierId: s2!.id, number: `PO-${tag}2`, status: "draft" },
    ]);

    const ctx = {
      user: { id: userId, name: `Manager ${tag}`, email: `${userId}@example.test` },
      garage: { id: garageId, name: `Export Garage ${tag}`, code, status: "active" },
      staff: { id: me!.id, name: `Manager ${tag}`, roleKey: "manager", roleName: "Garage Manager" },
      branch: { id: b!.id, name: "Baner", code: "BNR" },
      branches: [{ id: b!.id, name: "Baner", code: "BNR", isPrimary: true, products: ["garage", "inventory"] }],
      products: ["garage", "inventory"],
      memberships: [],
      platform: null,
      access: { modules: [], permissions: {} },
    };
    const seeded = { tag, ctx, garageId };
    garages.push(seeded);
    return seeded;
  }

  let A: Seeded;
  let B: Seeded;

  beforeAll(async () => {
    A = await seedGarage("A");
    B = await seedGarage("B");
  });

  afterAll(async () => {
    for (const g of garages) {
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, g.garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, g.garageId));
      await db.delete(schema.supplier).where(eq(schema.supplier.garageId, g.garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, g.garageId));
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, g.garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, g.garageId));
    }
    await db.delete(schema.rateLimit).where(like(schema.rateLimit.key, `app:export:user:${userPrefix}%`));
    await db.delete(schema.user).where(like(schema.user.id, `${userPrefix}%`));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  // Each call starts with a fresh export limit, so the cases below don't use up the window.
  const as = async (g: Seeded, rights: string[]) => {
    auth.ctx = g.ctx;
    auth.rights = new Set(rights);
    await db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, `app:export:user:${userPrefix}-${g.tag}`));
  };

  describe("exportCsv helper", () => {
    const build = () => ({
      header: ["Name", "Amount"],
      rows: [
        ["=HYPERLINK(\"http://x\")", "-12.50"],
        ["@Fleet, Pune", 0],
      ],
      audit: { entityType: "customer", summary: "Exported 2 test rows" },
    });

    it("refuses without the export right and writes nothing", async () => {
      const { exportCsv } = await import("@bms-carvolf/core/server/export");
      await as(A, ["customers.view"]);
      const res = await exportCsv({ module: "customers", filename: () => "test", build });
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("Name,Amount");
    });

    it("serves CSV with a dated file name, escapes formula cells and logs the export", async () => {
      const { exportCsv } = await import("@bms-carvolf/core/server/export");
      await as(A, ["customers.export"]);
      const res = await exportCsv({ module: "customers", request: new Request("http://localhost/x?q=1"), filename: (ctx) => `test-${ctx.garage.code}/..`, build });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-disposition")).toMatch(new RegExp(`^attachment; filename="test-EXPA${stamp}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`));
      expect(await lines(res)).toEqual(["Name,Amount", `"'=HYPERLINK(""http://x"")",-12.50`, `"'@Fleet, Pune",0`]);
      const logs = await db
        .select()
        .from(schema.activityLog)
        .where(and(eq(schema.activityLog.garageId, A.garageId), eq(schema.activityLog.action, "export"), eq(schema.activityLog.summary, "Exported 2 test rows")));
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ entityType: "customer", actorId: `${userPrefix}-A` });
    });

    it("answers 429 with Retry-After once the per-user limit is used up", async () => {
      const { exportCsv } = await import("@bms-carvolf/core/server/export");
      const { limitByUser, RATE_LIMITS } = await import("@bms-carvolf/core/server/rate-limit");
      await as(A, ["customers.export"]);
      const userId = `${userPrefix}-A`;
      for (let i = 0; i < RATE_LIMITS.exportUser.max; i++) await limitByUser("export", userId, RATE_LIMITS.exportUser);
      const res = await exportCsv({ module: "customers", filename: () => "test", build });
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      await db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, `app:export:user:${userId}`));
    });
  });

  describe("list exports", () => {
    type Case = {
      name: string;
      route: () => Promise<{ GET: (r: Request) => Promise<Response> }>;
      right: string;
      query: string;
      header: string;
      /** Identifier in garage `tag`'s matching row, and one the filter excludes. */
      match: (tag: string) => string;
      excluded: (tag: string) => string;
      /** The export is for CarVolf Super Admins only: garage roles get 403 even with the right. */
      superAdminOnly?: boolean;
    };
    const cases: Case[] = [
      {
        name: "invoices",
        route: () => import("@/app/(garage)/invoices/export/route"),
        right: "invoices.export",
        query: "status=paid",
        header: "Invoice No.,Kind,Job ID,Date,Due Date,Customer,Vehicle,Registration,Amount,Paid,Balance,Status,Overdue,Pay Later",
        match: (t) => `INV-${t}1,Tax Invoice,JOB${t}${stamp}1`,
        excluded: (t) => `Pune Fleet ${t}`,
      },
      {
        name: "estimates",
        route: () => import("@/app/(garage)/estimates/export/route"),
        right: "estimates.export",
        query: "status=approved",
        header: "Estimate No.,Version,Job ID,Customer,Vehicle,Registration,Labour,Parts,Total,Status,Valid Until",
        match: (t) => `EST-${t}1,1,JOB${t}${stamp}1`,
        excluded: (t) => `EST-${t}2`,
      },
      {
        name: "customers",
        route: () => import("@/app/(garage)/customers/export/route"),
        right: "customers.export",
        query: "type=fleet",
        header: "Code,Customer,Company,Type,Mobile,City,Vehicles,Last Visit,Lifetime Spend",
        match: (t) => `CU-${t}2,Pune Fleet ${t},,Fleet,98290 22222`,
        excluded: (t) => `CU-${t}1`,
        // Since 17 Dec 2026 (seesCustomerList); garage roles reach customers through vehicles.
        superAdminOnly: true,
      },
      {
        name: "vehicles",
        route: () => import("@/app/(garage)/vehicles/export/route"),
        right: "vehicles.export",
        query: "fuel=diesel",
        header: "Registration,Make,Model,Variant,Year,Fuel,Owner,Owner Mobile,Last Service,Status",
        match: (t) => `MH 12 ${t}B 2002,Tata,Nexon,,,Diesel,Pune Fleet ${t},98290 22222`,
        excluded: (t) => `MH 12 ${t}A 1001`,
      },
      {
        name: "job cards",
        route: () => import("@/app/(garage)/job-sheets/export/route"),
        right: "job_sheets.export",
        query: "tab=all&status=awaiting_qc&engineer=all",
        header: "Job Card No.,Job ID,Customer,Vehicle,Registration,Engineer,Bay,Started,Expected,Overdue,Status,Est. Total",
        match: (t) => `WO-${t}1,JOB${t}${stamp}1,Ravi Sharma ${t}`,
        excluded: (t) => `WO-${t}2`,
      },
      {
        name: "purchase orders",
        route: () => import("@/app/(garage)/inventory/purchase-orders/export/route"),
        right: "inventory.export",
        query: "status=pending",
        header: "PO No.,Date,Supplier,Items,Total,Status,Expected",
        match: (t) => `PO-${t}1`,
        excluded: (t) => `PO-${t}2`,
      },
      {
        name: "suppliers",
        route: () => import("@/app/(garage)/inventory/suppliers/export/route"),
        right: "inventory.export",
        query: "status=inactive",
        header: "Supplier,Type,Contact,Phone,GSTIN,Payment Terms (Days),Open POs,Default,Status",
        match: (t) => `Old Vendor ${t},,,,,,1,No,Inactive`,
        excluded: (t) => `Bosch Distributors ${t}`,
      },
      {
        name: "staff",
        route: () => import("@/app/(garage)/staff/export/route"),
        right: "staff.export",
        query: "status=disabled",
        header: "Employee Code,Name,Designation,Role,Mobile,Branches,Login,Driver,Status",
        match: (t) => `EMP-${t}2,Former Fitter ${t}`,
        excluded: (t) => `EMP-${t}1`,
      },
      {
        name: "delivery",
        route: () => import("@/app/(garage)/delivery/export/route"),
        right: "delivery.export",
        // Delivered vehicles are under Completed Jobs now, so the delivery list only has what's still to leave.
        query: "tab=ready",
        header: "Job ID,Job Card No.,Customer,Vehicle,Registration,Bill,Balance,Status,Gate Pass No.,Ready Since,Delivered",
        match: (t) => `JOB${t}${stamp}1,WO-${t}1,Ravi Sharma ${t}`,
        excluded: (t) => `JOB${t}${stamp}2`,
      },
      {
        name: "QC history",
        route: () => import("@/app/(garage)/qc/history/export/route"),
        right: "qc.export",
        query: "result=fail",
        header: "Checked,Job Card No.,Job ID,Vehicle,Registration,Attempt,Result,Score,Failed Items,Inspector",
        match: (t) => `WO-${t}2,JOB${t}${stamp}2`,
        excluded: (t) => `WO-${t}1`,
      },
    ];

    it.each(cases)("$name: applies the filters and stays inside the garage", async (c) => {
      const { GET } = await c.route();
      const req = (q: string) => new Request(`http://localhost/export?${q}`);

      await as(B, []);
      expect((await GET(req(c.query))).status).toBe(403);

      await as(B, [c.right]);
      if (c.superAdminOnly) {
        // A garage role with the export right is still refused; a Super Admin working in garage B
        // (platform role plus the module's view right, as seesCustomerList reads them) gets the CSV.
        expect((await GET(req(c.query))).status).toBe(403);
        const mod = c.right.split(".")[0]!;
        auth.ctx = {
          ...B.ctx,
          platform: { role: "super_admin", areas: [] },
          access: { modules: [mod], permissions: { [mod]: ["view", "export"] } },
        };
      }
      const filtered = await lines(await GET(req(c.query)));
      expect(filtered[0]).toBe(c.header);
      expect(filtered).toHaveLength(2);
      expect(filtered[1]).toContain(c.match("B"));
      expect(filtered.join("\n")).not.toContain(c.excluded("B"));

      // Unfiltered, garage B sees its rows and none of garage A's. For job cards and delivery,
      // "All" is only what that page works on (open job cards, vehicles still to leave), so a
      // row in another state stays out. Those two open on their first tab without ?tab=, so ask for All.
      const all = (await lines(await GET(req(c.name === "job cards" || c.name === "delivery" ? "tab=all" : "")))).join("\n");
      expect(all).toContain(c.match("B"));
      if (c.name !== "job cards" && c.name !== "delivery") expect(all).toContain(c.excluded("B"));
      expect(all).not.toContain(c.match("A"));
      expect(all).not.toContain(c.excluded("A"));
      expect(all).not.toContain(`EXPA${stamp}`);
    });

    it("never exports supplier bank details", async () => {
      const { GET } = await import("@/app/(garage)/inventory/suppliers/export/route");
      await as(B, ["inventory.export"]);
      const body = (await lines(await GET(new Request("http://localhost/export")))).join("\n");
      expect(body).toContain("Bosch Distributors B");
      expect(body).not.toMatch(/5010022|HDFC0001234/);
    });

    it("writes one audit entry per export with the row count", async () => {
      const logs = await db
        .select({ entityType: schema.activityLog.entityType, summary: schema.activityLog.summary })
        .from(schema.activityLog)
        .where(and(eq(schema.activityLog.garageId, B.garageId), eq(schema.activityLog.action, "export"), inArray(schema.activityLog.entityType, ["invoice", "supplier"])));
      expect(logs).toEqual(expect.arrayContaining([{ entityType: "invoice", summary: "Exported 1 invoice (Baner)" }, { entityType: "supplier", summary: "Exported 2 suppliers" }]));
    });
  });
});
