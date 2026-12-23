import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { overviewRange } from "@bms-carvolf/core/features/overview/periods";

const url = process.env.TEST_DATABASE_URL;

/** Fixed "today"; timestamps below are India time. */
const TODAY = "2026-11-14";
const ist = (s: string) => new Date(`${s}+05:30`);

describe.skipIf(!url)("reports (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  let garageId = "";
  let otherGarageId = "";
  let b1 = "";
  let b2 = "";
  let customerId = "";
  let otherCustomerId = "";
  let seq = 0;
  let q: typeof import("@bms-carvolf/core/features/reports/queries");

  type Line = { kind: "service" | "part" | "labour" | "other"; taxable: number; rate?: number; hsn?: string | null; qty?: string; inter?: boolean };

  /** An invoice with lines; header totals are the line sums (as priceInvoice writes them). */
  async function invoice(o: { lines: Line[]; issuedAt?: string; status?: "issued" | "void" | "draft"; kind?: "tax_invoice" | "payment_memo"; gstin?: string | null; branch?: string; garage?: string; customer?: string; discount?: number }) {
    const memo = o.kind === "payment_memo";
    const lines = o.lines.map((l) => {
      const tax = memo ? 0 : Math.round((l.taxable * (l.rate ?? 1800)) / 10000);
      const half = Math.round(tax / 2);
      return { ...l, cgst: l.inter ? 0 : half, sgst: l.inter ? 0 : tax - half, igst: l.inter ? tax : 0, total: l.taxable + tax };
    });
    const sum = (k: "taxable" | "cgst" | "sgst" | "igst" | "total") => lines.reduce((t, l) => t + l[k], 0);
    const [inv] = await db
      .insert(schema.invoice)
      .values({
        garageId: o.garage ?? garageId,
        branchId: o.branch ?? b1,
        customerId: o.customer ?? customerId,
        customerName: "Ravi Sharma",
        customerGstin: o.gstin ?? null,
        kind: o.kind ?? "tax_invoice",
        number: o.status === "draft" ? null : `RPT/${stamp}/${++seq}`,
        status: o.status ?? "issued",
        subtotal: sum("taxable") + (o.discount ?? 0),
        discount: o.discount ?? 0,
        taxableAmount: sum("taxable"),
        cgst: sum("cgst"),
        sgst: sum("sgst"),
        igst: sum("igst"),
        total: sum("total"),
        issuedAt: o.issuedAt ? ist(o.issuedAt) : null,
      })
      .returning();
    await db.insert(schema.invoiceLine).values(
      lines.map((l, i) => ({
        invoiceId: inv!.id,
        kind: l.kind,
        description: `${l.kind} ${i + 1}`,
        hsnSac: l.hsn ?? null,
        quantity: l.qty ?? "1",
        unitPrice: l.taxable,
        taxableAmount: l.taxable,
        taxRate: memo ? 0 : (l.rate ?? 1800),
        cgst: l.cgst,
        sgst: l.sgst,
        igst: l.igst,
        total: l.total,
        sortOrder: i,
      })),
    );
  }

  async function pay(amount: number, receivedAt: string, method: "upi" | "cash" | "card", o: { status?: "received" | "bounced" | "refunded"; branch?: string } = {}) {
    await db.insert(schema.payment).values({ garageId, branchId: o.branch ?? b1, customerId, receiptNumber: `RRC/${stamp}/${++seq}`, method, amount, status: o.status ?? "received", receivedAt: ist(receivedAt) });
  }

  async function stock(partNumber: string, o: { onHand: string; branch?: string; cost: number | null; category?: string | null; deleted?: boolean }) {
    const [p] = await db
      .insert(schema.part)
      .values({ garageId, partNumber: `${partNumber}-${stamp}`, name: partNumber, category: o.category ?? null, purchasePrice: o.cost, sellingPrice: 100_00, deletedAt: o.deleted ? new Date() : null })
      .returning();
    await db.insert(schema.stockLevel).values({ garageId, partId: p!.id, branchId: o.branch ?? b1, onHand: o.onHand });
    return p!.id;
  }

  async function visit(stage: "delivered" | "rwr" | "in_service", checkedIn: string, closed: string | null, branch = b1) {
    const n = ++seq;
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId, make: "Maruti", model: "Swift", variant: "VXi", registrationNo: `MH-12-RP-${n}`, registrationKey: `MH12RP${n}${stamp}`, qrToken: `qr-rpt-${stamp}-${n}` })
      .returning();
    await db.insert(schema.job).values({ garageId, branchId: branch, jobNumber: `RPT${stamp}_${String(n).padStart(4, "0")}`, customerId, vehicleId: v!.id, stage, checkedInAt: ist(checkedIn), closedAt: closed ? ist(closed) : null });
  }

  beforeAll(async () => {
    q = await import("@bms-carvolf/core/features/reports/queries");
    const [g, other] = await db
      .insert(schema.garage)
      .values([
        { code: `RPT${stamp}`, name: "Reports Test Garage" },
        { code: `RPX${stamp}`, name: "Other Garage" },
      ])
      .returning();
    garageId = g!.id;
    otherGarageId = other!.id;
    const [br1, br2] = await db
      .insert(schema.branch)
      .values([
        { garageId, code: "R1", name: "Baner" },
        { garageId, code: "R2", name: "Wakad" },
      ])
      .returning();
    b1 = br1!.id;
    b2 = br2!.id;
    const [c, oc] = await db
      .insert(schema.customer)
      .values([
        { garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" },
        { garageId: otherGarageId, code: "CU-0001", name: "Elsewhere", phone: "+919829012346" },
      ])
      .returning();
    customerId = c!.id;
    otherCustomerId = oc!.id;
    const [ob] = await db.insert(schema.branch).values({ garageId: otherGarageId, code: "X1", name: "Elsewhere" }).returning();

    // November, Baner.
    await invoice({ issuedAt: "2026-11-10T11:00:00", discount: 50_00, lines: [{ kind: "service", taxable: 1000_00, hsn: "9987" }, { kind: "part", taxable: 2000_00, hsn: "8708", qty: "2" }] });
    await invoice({ issuedAt: "2026-11-10T15:00:00", gstin: "08ABCDE1234F1Z0", lines: [{ kind: "labour", taxable: 500_00, hsn: "9987" }, { kind: "part", taxable: 1000_00, hsn: "8708", rate: 2800, qty: "1.5", inter: true }] });
    await invoice({ issuedAt: "2026-11-01T00:15:00", lines: [{ kind: "other", taxable: 300_00, hsn: null }] }); // 31 Oct in UTC, 1 Nov in India
    await invoice({ issuedAt: "2026-11-12T10:00:00", kind: "payment_memo", lines: [{ kind: "service", taxable: 400_00 }] });
    // Left out: voided, draft, October, other branch, other garage.
    await invoice({ issuedAt: "2026-11-11T10:00:00", status: "void", lines: [{ kind: "part", taxable: 9999_00 }] });
    await invoice({ status: "draft", lines: [{ kind: "part", taxable: 7777_00 }] });
    await invoice({ issuedAt: "2026-10-31T23:30:00", lines: [{ kind: "part", taxable: 111_00 }] });
    await invoice({ issuedAt: "2026-11-05T10:00:00", branch: b2, lines: [{ kind: "part", taxable: 222_00 }] });
    await invoice({ issuedAt: "2026-11-05T10:00:00", garage: otherGarageId, branch: ob!.id, customer: otherCustomerId, lines: [{ kind: "part", taxable: 333_00 }] });

    await pay(1000_00, "2026-11-10T12:00:00", "upi");
    await pay(500_00, "2026-11-10T18:00:00", "cash");
    await pay(2000_00, "2026-11-12T12:00:00", "upi");
    await pay(700_00, "2026-11-13T12:00:00", "card", { status: "bounced" });
    await pay(800_00, "2026-11-13T12:00:00", "card", { status: "refunded" });
    await pay(900_00, "2026-11-06T12:00:00", "cash", { branch: b2 });
    await pay(100_00, "2026-10-31T12:00:00", "upi");

    await stock("OIL", { onHand: "2.5", cost: 400_00, category: "Engine Oil" });
    await stock("PAD", { onHand: "3", cost: 1850_00, category: "Brakes" });
    await stock("PAD-B2", { onHand: "1", cost: 1850_00, category: "Brakes", branch: b2 });
    await stock("BULB", { onHand: "4", cost: null, category: null });
    await stock("EMPTY", { onHand: "0", cost: 500_00, category: "Brakes" });
    await stock("GONE", { onHand: "9", cost: 500_00, category: "Brakes", deleted: true });

    await visit("delivered", "2026-11-10T09:00:00", "2026-11-10T17:00:00"); // 8 hr
    await visit("delivered", "2026-11-03T09:00:00", "2026-11-05T09:00:00"); // 2 days
    await visit("delivered", "2026-10-20T09:00:00", "2026-11-02T09:00:00"); // 13 days, delivered in November
    await visit("delivered", "2026-10-01T09:00:00", "2026-10-30T09:00:00"); // October: left out
    await visit("rwr", "2026-11-10T09:00:00", "2026-11-11T09:00:00"); // returned unrepaired: left out
    await visit("in_service", "2026-11-12T09:00:00", null); // still open: left out
    await visit("delivered", "2026-11-10T09:00:00", "2026-11-12T09:00:00", b2); // Wakad
  });

  afterAll(async () => {
    for (const g of [garageId, otherGarageId].filter(Boolean)) {
      await db.delete(schema.payment).where(eq(schema.payment.garageId, g));
      await db.delete(schema.invoice).where(eq(schema.invoice.garageId, g));
      await db.delete(schema.job).where(eq(schema.job.garageId, g));
      await db.delete(schema.stockLevel).where(eq(schema.stockLevel.garageId, g));
      await db.delete(schema.part).where(eq(schema.part.garageId, g));
      await db.delete(schema.garage).where(eq(schema.garage.id, g));
    }
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  const month = overviewRange("month", TODAY);
  const baner = () => ({ garageId, branchIds: [b1] });

  it("adds up sales by issue date, splitting services, parts and other", async () => {
    const r = await q.salesReport(baner(), month, db);
    // Taxable: 3000 + 1500 + 300 + 400 (memo). Tax: 540 + 90 + 280 + 54 = 964.
    expect(r.totals).toEqual({ invoices: 4, taxInvoices: 3, memos: 1, services: 1900_00, parts: 3000_00, other: 300_00, discount: 50_00, taxable: 5200_00, tax: 964_00, total: 6164_00 });
    expect(r.days.map((d) => [d.date, d.invoices, d.total])).toEqual([
      ["2026-11-01", 1, 354_00],
      ["2026-11-10", 2, 5410_00],
      ["2026-11-12", 1, 400_00],
    ]);
    const all = await q.salesReport({ garageId, branchIds: [b1, b2] }, month, db);
    expect(all.totals.taxable).toBe(5422_00);
    const elsewhere = await q.salesReport({ garageId: otherGarageId, branchIds: [b1] }, month, db);
    expect(elsewhere.totals.invoices).toBe(0);
  });

  it("counts payments received, by method and day", async () => {
    const r = await q.collectionsReport(baner(), month, db);
    expect(r.totals).toEqual({ payments: 3, amount: 3500_00 });
    expect(r.byMethod).toEqual([
      { method: "upi", payments: 2, amount: 3000_00 },
      { method: "cash", payments: 1, amount: 500_00 },
    ]);
    expect(r.days).toEqual([
      { date: "2026-11-10", payments: 2, amount: 1500_00 },
      { date: "2026-11-12", payments: 1, amount: 2000_00 },
    ]);
  });

  it("builds the GSTR-1 tables from issued tax invoices", async () => {
    const r = await q.gstReport(baner(), month, db);
    // Payment memos carry no GST and are left out.
    expect(r.totals).toEqual({ invoices: 3, taxable: 4800_00, cgst: 342_00, sgst: 342_00, igst: 280_00, total: 5764_00 });
    expect(r.byRate).toEqual([
      { rate: 1800, taxable: 3800_00, cgst: 342_00, sgst: 342_00, igst: 0 },
      { rate: 2800, taxable: 1000_00, cgst: 0, sgst: 0, igst: 280_00 },
    ]);
    // GSTR-1: the GSTIN buyer goes to 4A per rate; everyone else is intra-state B2C small.
    expect(r.b2b.map((x) => [x.gstin, x.rate, x.taxable, x.cgst, x.igst, x.invoiceValue])).toEqual([
      ["08ABCDE1234F1Z0", 1800, 500_00, 45_00, 0, 1870_00],
      ["08ABCDE1234F1Z0", 2800, 1000_00, 0, 280_00, 1870_00],
    ]);
    expect(r.b2cl).toEqual([]);
    expect(r.b2cs).toEqual([{ pos: "", rate: 1800, taxable: 3300_00, cgst: 297_00, sgst: 297_00, igst: 0 }]);
    expect(r.hsnB2b.map((x) => [x.hsn, x.uqc, x.rate, x.quantity, x.taxable])).toEqual([
      ["8708", "NOS-NUMBERS", 2800, "1.5", 1000_00],
      ["9987", "NA", 1800, "0", 500_00],
    ]);
    expect(r.hsnB2c.map((x) => [x.hsn, x.uqc, x.rate, x.quantity, x.taxable])).toEqual([
      ["", "NOS-NUMBERS", 1800, "1", 300_00],
      ["8708", "NOS-NUMBERS", 1800, "2", 2000_00],
      ["9987", "NA", 1800, "0", 1000_00],
    ]);
    // Table 13 counts the voided November invoice as cancelled; the memo and October stay out.
    expect(r.docs).toEqual([{ prefix: `RPT/${stamp}/`, from: `RPT/${stamp}/1`, to: `RPT/${stamp}/5`, total: 4, cancelled: 1 }]);
    // Test branches have no state or GSTIN, and one line has no HSN.
    expect(r.issues.some((x) => x.problem.startsWith("No place of supply"))).toBe(true);
    expect(r.issues.some((x) => x.problem.includes("no HSN or SAC code"))).toBe(true);
  });

  it("values stock on hand at purchase price, leaving out empty and deleted parts", async () => {
    const r = await q.stockReport(baner(), 2, db);
    expect(r.totals).toEqual({ parts: 3, value: 6550_00, uncosted: 1 }); // 2.5 × 400 + 3 × 1850
    expect(r.byCategory).toEqual([
      { category: "Brakes", parts: 1, value: 5550_00, uncosted: 0 },
      { category: "Engine Oil", parts: 1, value: 1000_00, uncosted: 0 },
      { category: "Uncategorised", parts: 1, value: 0, uncosted: 1 },
    ]);
    expect(r.rows.map((p) => [p.name, Number(p.onHand), p.value])).toEqual([
      ["PAD", 3, 5550_00],
      ["OIL", 2.5, 1000_00],
    ]);
    expect(r.more).toBe(1);
    expect(r.belowZero).toEqual([]);
    const all = await q.stockReport({ garageId, branchIds: [b1, b2] }, 10, db);
    expect(all.totals.value).toBe(8400_00);

    // Fitted on a force-closed job card before stock arrived: listed apart, not valued.
    const filter = await stock("FILTER", { onHand: "-2", cost: 220_00 });
    const below = await q.stockReport(baner(), 2, db);
    expect(below.belowZero).toEqual([{ partId: filter, partNumber: `FILTER-${stamp}`, name: "FILTER", unit: "nos", onHand: "-2.000" }]);
    expect(below.totals).toEqual(r.totals);
    await db.delete(schema.stockLevel).where(eq(schema.stockLevel.partId, filter));
    const elsewhere = await q.stockReport({ garageId: otherGarageId, branchIds: [b1] }, 10, db);
    expect(elsewhere.totals.parts).toBe(0);
  });

  it("finds stock nobody has fitted or sold for 90 days, by value", async () => {
    // A branch of its own, so the other reports' stock doesn't count.
    const [b] = await db.insert(schema.branch).values({ garageId, code: "SLOW", name: "Slow Store" }).returning();
    const [b4] = await db.insert(schema.branch).values({ garageId, code: "SLOW2", name: "Second Store" }).returning();
    const ago = (days: number) => new Date(Date.now() - days * 864e5 - 60_000);
    type Move = [days: number, quantity: string, reason: (typeof schema.stockMovement.$inferInsert)["reason"], branch?: string];
    const held = async (name: string, onHand: string, cost: number | null, moves: Move[]) => {
      const id = await stock(name, { onHand, cost, branch: b!.id });
      await db.insert(schema.stockMovement).values(moves.map(([days, quantity, reason, at]) => ({ garageId, branchId: at ?? b!.id, partId: id, quantity, reason, createdAt: ago(days) })));
      return id;
    };
    const cable = await held("CABLE", "2", 500_00, [[400, "3", "opening"], [120, "-1", "used_in_service"]]);
    await held("LAMP", "1", 300_00, [[500, "1", "purchase_receipt"]]); // never used
    await held("BELT", "4", 50_00, [[200, "5", "opening"], [90, "-1", "counter_sale"], [5, "2", "purchase_receipt"]]); // restocked, still not used
    await held("SEAL", "4", null, [[300, "6", "opening"], [3, "-1", "damaged"], [2, "-1", "supplier_return"]]); // writing off or sending back isn't use
    await held("NEW", "9", 900_00, [[89, "9", "purchase_receipt"]]); // not here long enough
    await held("BUSY", "1", 100_00, [[400, "9", "opening"], [89, "-8", "used_in_service"]]);
    await held("GONE", "0", 100_00, [[400, "1", "opening"], [300, "-1", "counter_sale"]]);

    const r = await q.slowMovingReport({ garageId, branchIds: [b!.id] }, 10, db);
    expect(r.rows.map((x) => [x.name, x.days, x.value, x.lastUsedAt === null])).toEqual([
      ["CABLE", 120, 1000_00, false],
      ["LAMP", 500, 300_00, true],
      ["BELT", 90, 200_00, false],
      ["SEAL", 300, null, true],
    ]);
    expect(r.totals).toEqual({ parts: 4, value: 1500_00, uncosted: 1 });
    expect(r.buckets).toEqual({ d180: { parts: 2, value: 1200_00 }, d365: { parts: 1, value: 0 }, more: { parts: 1, value: 300_00 } });
    expect(r.stock).toEqual({ parts: 6, value: 1500_00 + 8100_00 + 100_00 });
    // The list is capped; the totals aren't.
    const short = await q.slowMovingReport({ garageId, branchIds: [b!.id] }, 1, db);
    expect([short.rows.length, short.totals.parts]).toEqual([1, 4]);

    // Selling well at another branch counts once that branch is covered too.
    await db.insert(schema.stockMovement).values({ garageId, branchId: b4!.id, partId: cable, quantity: "-1", reason: "counter_sale", createdAt: ago(1) });
    expect((await q.slowMovingReport({ garageId, branchIds: [b!.id] }, 10, db)).totals.parts).toBe(4);
    expect((await q.slowMovingReport({ garageId, branchIds: [b!.id, b4!.id] }, 10, db)).rows.map((x) => x.name)).not.toContain("CABLE");
    expect(await q.slowMovingReport({ garageId: otherGarageId, branchIds: [b!.id] }, 10, db)).toMatchObject({ totals: { parts: 0 }, stock: { parts: 0 }, rows: [] });
    await db.delete(schema.stockMovement).where(eq(schema.stockMovement.garageId, garageId));
  });

  it("times delivered visits from check-in to delivery", async () => {
    const r = await q.turnaroundReport(baner(), month, 10, db);
    expect(r.totals).toEqual({ jobs: 3, avgMinutes: Math.round((8 * 60 + 2 * 1440 + 13 * 1440) / 3), medianMinutes: 2 * 1440 });
    expect(r.buckets).toEqual({ d1: 1, d3: 1, d7: 0, more: 1 });
    expect(r.rows.map((j) => j.minutes)).toEqual([13 * 1440, 2 * 1440, 8 * 60]);
    expect(r.rows[0]).toMatchObject({ vehicle: "Maruti Swift VXi", customer: "Ravi Sharma" });
  });
});
