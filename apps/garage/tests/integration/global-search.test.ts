import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import type { Access } from "@bms-carvolf/authorization/access";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import type { SearchResults } from "@bms-carvolf/core/features/search/match";

/*
 * Header search: two garages hold the same registration, mobile, Job ID and invoice number.
 * Each garage's search returns only its own records, and a group is only searched when the
 * person may view the page its results open on.
 */

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("header search (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const reg = "MH-12-AB-3456";
  const phone = "+919829012345";
  const jobNumber = `GS${stamp}_0142`;
  const invoiceNumber = `INV-${stamp}-0418`;
  type Ids = { garage: string; vehicle: string; customer: string; job: string; workOrder: string; invoice: string };
  const A = {} as Ids;
  const B = {} as Ids;

  let searchGarage: typeof import("@bms-carvolf/core/features/search/queries").searchGarage;

  const access = (...modules: ModuleKey[]): Access => ({ modules, permissions: Object.fromEntries(modules.map((m) => [m, ["view"]])) });
  const everything = access("vehicles", "customers", "check_in", "job_sheets", "qc", "delivery", "completed", "invoices");
  const ids = (r: SearchResults) => ({
    vehicles: r.vehicles.map((h) => h.id),
    customers: r.customers.map((h) => h.id),
    jobs: r.jobs.map((h) => h.id),
    invoices: r.invoices.map((h) => h.id),
  });

  async function makeGarage(code: string, into: Ids) {
    const [g] = await db.insert(schema.garage).values({ code, name: `Garage ${code}` }).returning();
    const [b] = await db.insert(schema.branch).values({ garageId: g!.id, code: "T1", name: "Main Branch" }).returning();
    const [c] = await db.insert(schema.customer).values({ garageId: g!.id, code: "CU-0001", name: "Ravi Sharma", phone }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId: g!.id, customerId: c!.id, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: "MH12AB3456", qrToken: `qr-gs-${code}` })
      .returning();
    const [j] = await db
      .insert(schema.job)
      .values({ garageId: g!.id, branchId: b!.id, jobNumber, customerId: c!.id, vehicleId: v!.id, stage: "in_service", odometerIn: 42_100 })
      .returning();
    const [w] = await db.insert(schema.workOrder).values({ garageId: g!.id, jobId: j!.id, number: jobNumber }).returning();
    const [i] = await db
      .insert(schema.invoice)
      .values({ garageId: g!.id, branchId: b!.id, customerId: c!.id, jobId: j!.id, vehicleId: v!.id, number: invoiceNumber, status: "issued", customerName: "Ravi Sharma", subtotal: 2500_00, taxableAmount: 2500_00, total: 2500_00, issuedAt: new Date() })
      .returning();
    Object.assign(into, { garage: g!.id, vehicle: v!.id, customer: c!.id, job: j!.id, workOrder: w!.id, invoice: i!.id });
  }

  beforeAll(async () => {
    ({ searchGarage } = await import("@bms-carvolf/core/features/search/queries"));
    await makeGarage(`GSA${stamp}`, A);
    await makeGarage(`GSB${stamp}`, B);
  });

  afterAll(async () => {
    for (const g of [A.garage, B.garage].filter(Boolean)) {
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, g));
      await db.delete(schema.job).where(eq(schema.job.garageId, g));
      await db.delete(schema.garage).where(eq(schema.garage.id, g));
    }
    await pool.end();
  });

  it("finds each kind of record by the code people type", async () => {
    const scope = { garageId: A.garage, access: everything };
    expect(ids(await searchGarage(scope, "mh12 ab3456")).vehicles).toEqual([A.vehicle]);
    expect(ids(await searchGarage(scope, jobNumber.toLowerCase())).jobs).toEqual([A.job]);
    expect(ids(await searchGarage(scope, invoiceNumber.replaceAll("-", " "))).invoices).toEqual([A.invoice]);
    const byPhone = ids(await searchGarage(scope, "98290 12345"));
    expect(byPhone.customers).toEqual([A.customer]);
    expect(byPhone.vehicles).toEqual([A.vehicle]);
  });

  it("opens records where their stage says, in the same app", async () => {
    const r = await searchGarage({ garageId: A.garage, access: everything }, jobNumber);
    expect(r.jobs[0]?.href).toBe(`/job-sheets/${A.workOrder}`);
    expect(r.vehicles).toEqual([]);
    const v = await searchGarage({ garageId: A.garage, access: everything }, reg);
    expect(v.vehicles[0]).toMatchObject({ title: reg, href: `/vehicles/${A.vehicle}` });
  });

  it("never returns another garage's records (tenant isolation)", async () => {
    for (const q of [reg, "9829012345", jobNumber, invoiceNumber]) {
      const fromB = ids(await searchGarage({ garageId: B.garage, access: everything }, q));
      const all = [...fromB.vehicles, ...fromB.customers, ...fromB.jobs, ...fromB.invoices];
      expect(all).not.toContain(A.vehicle);
      expect(all).not.toContain(A.customer);
      expect(all).not.toContain(A.job);
      expect(all).not.toContain(A.invoice);
      expect(all.length).toBeGreaterThan(0);
    }
    const fromB = ids(await searchGarage({ garageId: B.garage, access: everything }, "9829012345"));
    expect(fromB).toEqual({ vehicles: [B.vehicle], customers: [B.customer], jobs: [], invoices: [] });
  });

  it("skips groups the person may not view", async () => {
    const noInvoices = access("vehicles", "job_sheets");
    expect((await searchGarage({ garageId: A.garage, access: noInvoices }, invoiceNumber)).invoices).toEqual([]);
    expect((await searchGarage({ garageId: A.garage, access: noInvoices }, "9829012345")).customers).toEqual([]);
    expect((await searchGarage({ garageId: A.garage, access: access("invoices") }, jobNumber)).jobs).toEqual([]);
    expect((await searchGarage({ garageId: A.garage, access: access("invoices") }, reg)).vehicles).toEqual([]);
  });

  it("leaves archived vehicles and customers out", async () => {
    await db.update(schema.vehicle).set({ deletedAt: new Date() }).where(eq(schema.vehicle.id, A.vehicle));
    await db.update(schema.customer).set({ deletedAt: new Date() }).where(eq(schema.customer.id, A.customer));
    const r = ids(await searchGarage({ garageId: A.garage, access: everything }, "9829012345"));
    expect(r.vehicles).toEqual([]);
    expect(r.customers).toEqual([]);
    await db.update(schema.vehicle).set({ deletedAt: null }).where(eq(schema.vehicle.id, A.vehicle));
    await db.update(schema.customer).set({ deletedAt: null }).where(eq(schema.customer.id, A.customer));
  });
});
