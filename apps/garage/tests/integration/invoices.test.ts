import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { InvoiceError } from "@bms-carvolf/core/features/invoices/service";
import { issueDraftInvoice, reissueInvoice, saveInvoiceDraft, voidAndRestock, type InvoiceDraftInput } from "@bms-carvolf/core/features/invoices/drafts";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";
import type { ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import type { InvoiceLineDraft } from "@bms-carvolf/core/features/invoices/schemas";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("invoices (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `inv-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let otherCustomerId = "";
  let vehicleId = "";
  let jobId = "";
  let partId = "";
  let rajasthan = "";
  let maharashtra = "";
  let ctx: ServiceActor;

  const part = (quantity: string, unitPrice = 500_00): InvoiceLineDraft => ({
    kind: "part",
    garageServiceId: null,
    partId,
    description: "Brake pads — front",
    hsnSac: null,
    quantity,
    unit: "set",
    unitPrice,
    discount: 0,
    taxRate: 1800,
  });
  const labour = (unitPrice: number, discount = 0): InvoiceLineDraft => ({
    kind: "labour",
    garageServiceId: null,
    partId: null,
    description: "Brake service labour",
    hsnSac: "998714",
    quantity: "1",
    unit: "nos",
    unitPrice,
    discount,
    taxRate: 1800,
  });
  const input = (over: Partial<InvoiceDraftInput> = {}): InvoiceDraftInput => ({
    customerId,
    vehicleId,
    customerGstin: null,
    placeOfSupplyStateId: rajasthan,
    withGst: true,
    lines: [part("2"), labour(300_00, 50_00)],
    dueDate: null,
    notes: null,
    terms: null,
    ...over,
  });
  const get = async (id: string) => (await db.select().from(schema.invoice).where(eq(schema.invoice.id, id)))[0]!;
  const lines = (id: string) => db.select().from(schema.invoiceLine).where(eq(schema.invoiceLine.invoiceId, id)).orderBy(asc(schema.invoiceLine.sortOrder));
  const level = () => db.transaction((tx) => readLevel(tx, { garageId, branchId, partId }));

  beforeAll(async () => {
    // CI migrates an empty database and doesn't seed masters, so add the two states the GST
    // cases need when they're missing (a seeded database already has them). Conflicts are
    // ignored so test files running in parallel can't collide.
    await db
      .insert(schema.state)
      .values([
        { name: "Rajasthan", code: "RJ", gstCode: "08" },
        { name: "Maharashtra", code: "MH", gstCode: "27" },
      ])
      .onConflictDoNothing();
    const states = await db.select().from(schema.state).where(inArray(schema.state.gstCode, ["08", "27"]));
    rajasthan = states.find((s) => s.gstCode === "08")!.id;
    maharashtra = states.find((s) => s.gstCode === "27")!.id;
    await db.insert(schema.user).values({ id: userId, name: "Accountant", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `INV${stamp}`, name: "Invoice Test Garage", gstin: "08AABCS1429B1ZX" }).returning();
    garageId = g!.id;
    // These tests count stock (the Parts Catalogue's Track Inventory switch on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch", stateId: rajasthan }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345", addressLine1: "12 MI Road" }).returning();
    customerId = c!.id;
    const [c2] = await db.insert(schema.customer).values({ garageId, code: "CU-0002", name: "Priya Mehta", phone: "+919829054321" }).returning();
    otherCustomerId = c2!.id;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", registrationNo: "RJ-14-CB-7781", registrationKey: "RJ14CB7781", qrToken: `qri-${stamp}` })
      .returning();
    vehicleId = v!.id;
    const [j] = await db.insert(schema.job).values({ garageId, branchId, jobNumber: `INV${stamp}_0001`, customerId, vehicleId, stage: "in_service" }).returning();
    jobId = j!.id;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "BP-F-SW", name: "Brake pads — front", unit: "set", hsnCode: "87083000", sellingPrice: 500_00 }).returning();
    partId = p!.id;
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId }, { quantity: "10", reason: "opening" }));
    ctx = {
      user: { id: userId, name: "Accountant", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Accountant", roleKey: "accountant", roleName: "Accountant" },
    };
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.stockLevel).where(eq(schema.stockLevel.garageId, garageId));
      await db.delete(schema.payment).where(eq(schema.payment.garageId, garageId));
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  let counterId = "";

  it("drafts a counter sale with totals worked out on the server", async () => {
    const { id, created } = await db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, input()));
    counterId = id;
    expect(created).toBe(true);
    const inv = await get(id);
    // 2 × 500 + (300 − 50) = 1250 taxable; 18% = 225 → 112.50 + 112.50
    expect(inv).toMatchObject({
      status: "draft",
      number: null,
      kind: "tax_invoice",
      jobId: null,
      subtotal: 1300_00,
      discount: 50_00,
      taxableAmount: 1250_00,
      cgst: 112_50,
      sgst: 112_50,
      igst: 0,
      total: 1475_00,
      isInterState: false,
      sellerGstin: "08AABCS1429B1ZX",
      billingAddress: { line1: "12 MI Road" },
    });
    const ls = await lines(id);
    expect(ls[0]).toMatchObject({ kind: "part", partId, hsnSac: "87083000", unit: "set", quantity: "2.000" });
    expect(ls[1]).toMatchObject({ kind: "labour", taxableAmount: 250_00, discount: 50_00 });
  });

  it("issues the counter sale with an INV number and takes its parts out of stock", async () => {
    expect((await level()).onHand).toBe("10");
    const { number } = await db.transaction((tx) => issueDraftInvoice(tx, ctx, counterId));
    expect(number).toEqual("INV-0001");
    expect(await get(counterId)).toMatchObject({ status: "issued", number });
    expect((await level()).onHand).toBe("8");
    const moves = await db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.garageId, garageId), eq(schema.stockMovement.refId, counterId)));
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ quantity: "-2.000", refType: "invoice", reason: "counter_sale" });
    await expect(db.transaction((tx) => saveInvoiceDraft(tx, ctx, { invoiceId: counterId }, input()))).rejects.toThrow(InvoiceError);
  });

  it("blocks issue when stock is short and doesn't use up a number", async () => {
    const { id } = await db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, input({ lines: [part("50")] })));
    await expect(db.transaction((tx) => issueDraftInvoice(tx, ctx, id))).rejects.toThrow(/Brake pads — front: Only 8/);
    expect(await get(id)).toMatchObject({ status: "draft", number: null });
    await db.transaction((tx) => saveInvoiceDraft(tx, ctx, { invoiceId: id }, input({ lines: [part("1")] })));
    expect((await db.transaction((tx) => issueDraftInvoice(tx, ctx, id))).number).toEqual("INV-0002");
    expect((await level()).onHand).toBe("7");
  });

  it("GST off makes a payment memo with no tax, numbered in the PM series", async () => {
    const { id } = await db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, input({ withGst: false, lines: [labour(999_50)] })));
    const inv = await get(id);
    expect(inv).toMatchObject({ kind: "payment_memo", taxableAmount: 999_50, cgst: 0, sgst: 0, igst: 0, roundOff: 50, total: 1000_00 });
    expect((await lines(id))[0]).toMatchObject({ taxRate: 0, cgst: 0, total: 999_50 });
    expect((await db.transaction((tx) => issueDraftInvoice(tx, ctx, id))).number).toEqual("PM-0001");
  });

  it("charges IGST when the place of supply is another state", async () => {
    const { id } = await db.transaction((tx) =>
      saveInvoiceDraft(tx, ctx, { branchId }, input({ placeOfSupplyStateId: maharashtra, customerGstin: "27AAPFU0939F1ZV", lines: [labour(1000_00)] })),
    );
    expect(await get(id)).toMatchObject({ isInterState: true, cgst: 0, sgst: 0, igst: 180_00, total: 1180_00, customerGstin: "27AAPFU0939F1ZV", placeOfSupplyStateId: maharashtra });
  });

  it("rejects a vehicle that isn't the customer's and a past due date", async () => {
    await expect(db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, input({ customerId: otherCustomerId })))).rejects.toThrow(/doesn't belong/);
    await expect(db.transaction((tx) => saveInvoiceDraft(tx, ctx, { branchId }, input({ dueDate: "2020-01-01" })))).rejects.toThrow(/past/);
  });

  let jobInvoiceId = "";

  it("edits a job's draft (keeping the job's customer), issues after QC without moving stock", async () => {
    const [draft] = await db
      .insert(schema.invoice)
      .values({ garageId, branchId, jobId, customerId, vehicleId, customerName: "Ravi Sharma", subtotal: 100_00, taxableAmount: 100_00, total: 100_00 })
      .returning();
    jobInvoiceId = draft!.id;
    await db.insert(schema.invoiceLine).values({ invoiceId: jobInvoiceId, kind: "labour", description: "Labour", unitPrice: 100_00, taxableAmount: 100_00, total: 100_00 });

    await db.transaction((tx) =>
      saveInvoiceDraft(tx, ctx, { invoiceId: jobInvoiceId }, input({ customerId: otherCustomerId, vehicleId: null, lines: [part("1", 600_00), labour(400_00)] })),
    );
    const edited = await get(jobInvoiceId);
    expect(edited).toMatchObject({ customerId, vehicleId, jobId, taxableAmount: 1000_00, total: 1180_00, status: "draft" });

    await expect(db.transaction((tx) => issueDraftInvoice(tx, ctx, jobInvoiceId))).rejects.toThrow(/isn't completed yet/);
    await db.update(schema.job).set({ stage: "ready_for_delivery" }).where(eq(schema.job.id, jobId));
    const before = (await level()).onHand;
    const { number } = await db.transaction((tx) => issueDraftInvoice(tx, ctx, jobInvoiceId));
    expect(number).toEqual("INV-0003");
    expect((await level()).onHand).toBe(before);
  });

  it("voids the job invoice keeping its number, then reissues a draft with the same lines once", async () => {
    await db.transaction((tx) => voidAndRestock(tx, ctx, jobInvoiceId, "Wrong labour rate"));
    expect(await get(jobInvoiceId)).toMatchObject({ status: "void", number: "INV-0003", voidReason: "Wrong labour rate" });

    const { id } = await db.transaction((tx) => reissueInvoice(tx, ctx, jobInvoiceId));
    const fresh = await get(id);
    expect(fresh).toMatchObject({ status: "draft", number: null, jobId, customerId, total: 1180_00 });
    const copied = await lines(id);
    expect(copied.map((l) => [l.kind, l.description, l.total])).toEqual((await lines(jobInvoiceId)).map((l) => [l.kind, l.description, l.total]));
    await expect(db.transaction((tx) => reissueInvoice(tx, ctx, jobInvoiceId))).rejects.toThrow(/already has a draft/);

    expect((await db.transaction((tx) => issueDraftInvoice(tx, ctx, id))).number).toEqual("INV-0004");
  });

  it("voiding a counter sale puts its parts back in stock; counter sales aren't reissued", async () => {
    const before = Number((await level()).onHand);
    const r = await db.transaction((tx) => voidAndRestock(tx, ctx, counterId, "Customer returned the pads"));
    expect(r).toEqual({ number: "INV-0001", restocked: 1 });
    expect(Number((await level()).onHand)).toBe(before + 2);
    await expect(db.transaction((tx) => reissueInvoice(tx, ctx, counterId))).rejects.toThrow(InvoiceError);
  });
});
