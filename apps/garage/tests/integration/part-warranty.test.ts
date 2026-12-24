import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { addWorkOrderLines, createWorkOrder, issueReservedParts, syncWorkOrderLines } from "@bms-carvolf/core/features/job-sheets/service";
import { createDraftInvoiceFromWorkOrder, InvoiceError } from "@bms-carvolf/core/features/invoices/service";
import { issueInvoice } from "@bms-carvolf/core/features/invoices/billing";
import { adjustStock, readLevel } from "@bms-carvolf/core/server/inventory/stock";

/* A job card part Covered in Warranty: free to the customer on the card and the invoice, while stock moves as usual. */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("parts under warranty (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `warranty-test-${stamp}`;
  let garageId = "";
  let branchId = "";
  let customerId = "";
  let pads = "";
  let ctx: ServiceActor;
  let n = 0;

  const padsLine = (over: { underWarranty?: boolean; quantity?: string } = {}) => ({ kind: "part" as const, partId: pads, description: "Brake pads — front", quantity: "1", unitPrice: 1450_00, discount: 50_00, taxRate: 1800, ...over });
  const lines = (woId: string) => db.select().from(schema.workOrderLine).where(eq(schema.workOrderLine.workOrderId, woId)).orderBy(asc(schema.workOrderLine.sortOrder));

  /** A new visit (its own vehicle) with an empty job card. */
  async function newCard() {
    const reg = `MH12WR${1000 + n++}`;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: reg, qrToken: `qr-wr-${stamp}-${n}` }).returning();
    const visit = await db.transaction((tx) => checkInVehicle(tx, ctx, { branchId, customerId, vehicleId: v!.id, source: "walk_in", complaint: "Brake noise", odometerIn: 42100 }));
    const wo = await db.transaction((tx) => createWorkOrder(tx, ctx, { jobId: visit.id, source: "manual", tasks: [], lines: [] }));
    return { woId: wo.id, jobId: visit.id };
  }

  /** Draft the card's invoice and issue it, with the visit past QC. */
  async function invoiceCard(card: { woId: string; jobId: string }) {
    await db.update(schema.job).set({ stage: "ready_for_delivery" }).where(eq(schema.job.id, card.jobId));
    const draft = await db.transaction((tx) => createDraftInvoiceFromWorkOrder(tx, ctx, card.woId));
    await db.transaction((tx) => issueInvoice(tx, ctx, draft.id));
    const [inv] = await db.select().from(schema.invoice).where(eq(schema.invoice.id, draft.id));
    return { inv: inv!, lines: await db.select().from(schema.invoiceLine).where(eq(schema.invoiceLine.invoiceId, draft.id)).orderBy(asc(schema.invoiceLine.sortOrder)) };
  }

  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Advisor", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `WR${stamp}`, name: "Warranty Test Garage" }).returning();
    garageId = g!.id;
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Baner" }).returning();
    branchId = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "BP-SW", name: "Brake pads — front", unit: "set", sellingPrice: 1450_00, purchasePrice: 900_00, taxRate: 1800 }).returning();
    pads = p!.id;
    ctx = {
      user: { id: userId, name: "Advisor", email: `${userId}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000000", name: "Advisor", roleKey: null, roleName: "Advisor" },
      branches: [{ id: branchId, name: "Baner", code: "T1", isPrimary: true }],
    } as unknown as ServiceActor;
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId, partId: pads, userId }, { quantity: "20", reason: "opening" }));
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, garageId));
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
      await db.delete(schema.purchaseOrder).where(eq(schema.purchaseOrder.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("saves the part at ₹0 whatever price was sent, and still takes it from stock", async () => {
    const card = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, card.woId, { lines: [padsLine({ underWarranty: true }), padsLine()] }));
    const [free, charged] = await lines(card.woId);
    expect(free).toMatchObject({ underWarranty: true, unitPrice: 0, discount: 0, taxAmount: 0, total: 0, availability: "reserved" });
    expect(charged).toMatchObject({ underWarranty: false, unitPrice: 1450_00, total: 1652_00 });
    const before = await readLevel(db as never, { garageId, branchId, partId: pads });
    await db.transaction((tx) => issueReservedParts(tx, ctx, card.woId));
    const after = await readLevel(db as never, { garageId, branchId, partId: pads });
    expect(Number(before.onHand) - Number(after.onHand)).toBe(2);
  });

  it("ignores the flag on labour", async () => {
    const card = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, card.woId, { lines: [{ kind: "labour", description: "Brake cleaning", quantity: "1", unitPrice: 600_00, taxRate: 1800, underWarranty: true }] }));
    expect((await lines(card.woId))[0]).toMatchObject({ underWarranty: false, unitPrice: 600_00 });
  });

  it("stays free when an approved estimate prices the same part", async () => {
    const card = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, card.woId, { lines: [padsLine({ underWarranty: true })] }));
    await db.transaction((tx) => syncWorkOrderLines(tx, ctx, card.woId, [padsLine({ quantity: "2" })]));
    const ls = await lines(card.woId);
    expect(ls).toHaveLength(1);
    expect(ls[0]).toMatchObject({ underWarranty: true, quantity: "2.000", unitPrice: 0, total: 0 });
  });

  it("names the warranty on the invoice and bills only the rest", async () => {
    const card = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, card.woId, { lines: [padsLine({ underWarranty: true }), { kind: "labour", description: "Brake cleaning", quantity: "1", unitPrice: 600_00, taxRate: 1800 }] }));
    const { inv, lines: ls } = await invoiceCard(card);
    expect(ls.map((l) => [l.description, l.total])).toEqual([["Brake pads — front (Warranty)", 0], ["Brake cleaning", 708_00]]);
    expect(inv).toMatchObject({ status: "issued", total: 708_00, paymentStatus: "unpaid" });
  });

  it("issues a ₹0 invoice as paid when everything was under warranty, and refuses any other ₹0 invoice", async () => {
    const covered = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, covered.woId, { lines: [padsLine({ underWarranty: true })] }));
    expect((await invoiceCard(covered)).inv).toMatchObject({ status: "issued", total: 0, paymentStatus: "paid" });

    const free = await newCard();
    await db.transaction((tx) => addWorkOrderLines(tx, ctx, free.woId, { lines: [{ ...padsLine(), unitPrice: 0, discount: 0 }] }));
    await expect(invoiceCard(free)).rejects.toThrow(InvoiceError);
    const [still] = await db.select().from(schema.invoice).where(and(eq(schema.invoice.garageId, garageId), eq(schema.invoice.jobId, free.jobId)));
    expect(still!.status).toBe("draft");
  });
});
