import "server-only";
import { STOCK_COST_ENABLED } from "@bms-carvolf/config/inventory";
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lt, sql, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { branch, customer, invoice, invoiceLine, job, part, payment, state, stockLevel, stockMovement, vehicle } from "@bms-carvolf/database/schema";
import { db } from "../../server/db";
import type { DbOrTx } from "../../server/db/types";
import type { Range, Scope } from "../overview/queries";
import type { PaymentMethodKey } from "../payments/schemas";
import { buildGstr1, type GstLine, type GstReport, type TaxFigures } from "./gstr1";
import { SLOW_DAYS, type IdleBucket, type TurnaroundBucket } from "./reports";

/*
 * Reports reads (PR-143). Every function takes the garage and the branches to cover from a
 * caller that has already passed the report's access check and checked the branches against
 * ctx.branches. Aggregates run in SQL; money is paise; dates are India time.
 *
 * Sales and GST count issued documents by issue date (drafts and voided documents are left
 * out; GST lists voided tax invoices only as cancelled in table 13); GST covers tax invoices
 * only, since payment memos carry no tax. Collections count
 * payments received (bounced and refunded ones are left out). Turnaround covers visits
 * delivered in the period, from check-in to delivery.
 */

export type { Range, Scope };

const istStart = (d: string) => sql`(${d}::date::timestamp at time zone 'Asia/Kolkata')`;
const inRange = (col: SQLWrapper, r: Range) => sql`${col} >= ${istStart(r.from)} and ${col} < ${istStart(r.to)}`;
const istDay = (col: SQLWrapper) => sql<string>`to_char(${col} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
const sumPaise = (col: SQLWrapper) => sql<string>`coalesce(sum(${col}), 0)`;
const n = (v: string | number | null | undefined) => Number(v ?? 0);

/** Issued documents of the scope in the range. */
const issuedIn = (s: Scope, r: Range) =>
  and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.status, "issued"), inRange(invoice.issuedAt, r));

// ---------- Sales ----------

export type SalesFigures = {
  invoices: number;
  /** Taxable value of service and labour lines. */
  services: number;
  parts: number;
  other: number;
  discount: number;
  taxable: number;
  tax: number;
  total: number;
};
export type SalesDay = SalesFigures & { date: string };
export type SalesReport = { totals: SalesFigures & { taxInvoices: number; memos: number }; days: SalesDay[] };

const blank = (): SalesFigures => ({ invoices: 0, services: 0, parts: 0, other: 0, discount: 0, taxable: 0, tax: 0, total: 0 });

export async function salesReport(s: Scope, r: Range, q: DbOrTx = db): Promise<SalesReport> {
  const day = istDay(invoice.issuedAt);
  const [headers, lines] = await Promise.all([
    q
      .select({
        date: day,
        invoices: count(),
        memos: sql<number>`count(*) filter (where ${invoice.kind} = 'payment_memo')::int`,
        discount: sumPaise(invoice.discount),
        taxable: sumPaise(invoice.taxableAmount),
        tax: sumPaise(sql`${invoice.cgst} + ${invoice.sgst} + ${invoice.igst}`),
        total: sumPaise(invoice.total),
      })
      .from(invoice)
      .where(issuedIn(s, r))
      .groupBy(day)
      .orderBy(day),
    q
      .select({
        date: day,
        services: sumPaise(sql`case when ${invoiceLine.kind} in ('service', 'labour') then ${invoiceLine.taxableAmount} end`),
        parts: sumPaise(sql`case when ${invoiceLine.kind} = 'part' then ${invoiceLine.taxableAmount} end`),
        other: sumPaise(sql`case when ${invoiceLine.kind} = 'other' then ${invoiceLine.taxableAmount} end`),
      })
      .from(invoiceLine)
      .innerJoin(invoice, eq(invoice.id, invoiceLine.invoiceId))
      .where(issuedIn(s, r))
      .groupBy(day),
  ]);
  const byDay = new Map(lines.map((l) => [l.date, l]));
  const totals = { ...blank(), taxInvoices: 0, memos: 0 };
  const days = headers.map((h) => {
    const l = byDay.get(h.date);
    const d: SalesDay = {
      date: h.date,
      invoices: h.invoices,
      services: n(l?.services),
      parts: n(l?.parts),
      other: n(l?.other),
      discount: n(h.discount),
      taxable: n(h.taxable),
      tax: n(h.tax),
      total: n(h.total),
    };
    for (const k of Object.keys(blank()) as (keyof SalesFigures)[]) totals[k] += d[k];
    totals.memos += h.memos;
    return d;
  });
  totals.taxInvoices = totals.invoices - totals.memos;
  return { totals, days };
}

// ---------- Collections ----------

export type CollectionsReport = {
  totals: { payments: number; amount: number };
  byMethod: { method: PaymentMethodKey; payments: number; amount: number }[];
  days: { date: string; payments: number; amount: number }[];
};

export async function collectionsReport(s: Scope, r: Range, q: DbOrTx = db): Promise<CollectionsReport> {
  const where = and(eq(payment.garageId, s.garageId), inArray(payment.branchId, s.branchIds), eq(payment.status, "received"), inRange(payment.receivedAt, r));
  const day = istDay(payment.receivedAt);
  const [methods, days] = await Promise.all([
    q.select({ method: payment.method, payments: count(), amount: sumPaise(payment.amount) }).from(payment).where(where).groupBy(payment.method).orderBy(desc(sql`sum(${payment.amount})`)),
    q.select({ date: day, payments: count(), amount: sumPaise(payment.amount) }).from(payment).where(where).groupBy(day).orderBy(day),
  ]);
  const byMethod = methods.map((m) => ({ method: m.method, payments: m.payments, amount: n(m.amount) }));
  return {
    totals: { payments: byMethod.reduce((t, m) => t + m.payments, 0), amount: byMethod.reduce((t, m) => t + m.amount, 0) },
    byMethod,
    days: days.map((d) => ({ date: d.date, payments: d.payments, amount: n(d.amount) })),
  };
}

// ---------- GST (GSTR-1) ----------

export type { GstReport, TaxFigures };

/**
 * GSTR-1 for the period: one row per line of an issued tax invoice, plus every numbered tax
 * invoice issued in the period (voided ones count as cancelled in table 13). Place of supply
 * falls back to the branch's state when the invoice has none. buildGstr1 sorts them into tables.
 */
export async function gstReport(s: Scope, r: Range, q: DbOrTx = db): Promise<GstReport> {
  const posState = alias(state, "pos_state");
  const branchState = alias(state, "branch_state");
  const scoped = and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.kind, "tax_invoice"), inRange(invoice.issuedAt, r));
  const [rows, documents] = await Promise.all([
    q
      .select({
        invoiceId: invoice.id,
        number: invoice.number,
        date: istDay(invoice.issuedAt),
        customerName: invoice.customerName,
        gstin: sql<string | null>`nullif(upper(trim(${invoice.customerGstin})), '')`,
        sellerGstin: sql<string | null>`nullif(upper(trim(coalesce(${invoice.sellerGstin}, ${branch.gstin}))), '')`,
        posCode: posState.gstCode,
        posName: posState.name,
        branchCode: branchState.gstCode,
        branchName: branchState.name,
        interState: invoice.isInterState,
        reverseCharge: invoice.reverseCharge,
        invoiceValue: invoice.total,
        invoiceIgst: invoice.igst,
        kind: invoiceLine.kind,
        hsn: invoiceLine.hsnSac,
        quantity: sql<string>`${invoiceLine.quantity}::text`,
        unit: invoiceLine.unit,
        rate: invoiceLine.taxRate,
        taxable: invoiceLine.taxableAmount,
        cgst: invoiceLine.cgst,
        sgst: invoiceLine.sgst,
        igst: invoiceLine.igst,
      })
      .from(invoiceLine)
      .innerJoin(invoice, eq(invoice.id, invoiceLine.invoiceId))
      .innerJoin(branch, eq(branch.id, invoice.branchId))
      .leftJoin(posState, eq(posState.id, invoice.placeOfSupplyStateId))
      .leftJoin(branchState, eq(branchState.id, branch.stateId))
      .where(and(scoped, eq(invoice.status, "issued")))
      .orderBy(invoice.issuedAt, invoiceLine.sortOrder),
    q
      .select({ number: invoice.number, status: invoice.status })
      .from(invoice)
      .where(and(scoped, inArray(invoice.status, ["issued", "void"]), isNotNull(invoice.number))),
  ]);
  const lines: GstLine[] = rows.map((x) => ({
    invoiceId: x.invoiceId,
    number: x.number ?? "",
    date: x.date,
    customerName: x.customerName,
    gstin: x.gstin,
    sellerGstin: x.sellerGstin,
    pos: x.posCode ? { code: x.posCode, name: x.posName! } : x.branchCode ? { code: x.branchCode, name: x.branchName! } : null,
    posFromBranch: !x.posCode && !!x.branchCode,
    // The stored flag, or IGST charged (older invoices may not have set the flag).
    interState: x.interState || n(x.invoiceIgst) > 0,
    reverseCharge: x.reverseCharge,
    invoiceValue: n(x.invoiceValue),
    kind: x.kind,
    hsn: x.hsn,
    quantity: x.quantity,
    unit: x.unit,
    rate: n(x.rate),
    taxable: n(x.taxable),
    cgst: n(x.cgst),
    sgst: n(x.sgst),
    igst: n(x.igst),
  }));
  return buildGstr1(
    lines,
    documents.map((d) => ({ number: d.number!, voided: d.status === "void" })),
  );
}

// ---------- Stock valuation ----------

export type StockRow = {
  partId: string;
  partNumber: string;
  name: string;
  category: string;
  unit: string;
  /** Numeric string, summed over the branches covered. */
  onHand: string;
  /** Purchase price per unit in paise, or the average cost once stock carries one; null when the part has none. */
  unitCost: number | null;
  /** On hand × that, rounded to the paisa; null without one. */
  value: number | null;
};
export type StockReport = {
  totals: { parts: number; value: number; uncosted: number };
  byCategory: { category: string; parts: number; value: number; uncosted: number }[];
  rows: StockRow[];
  /** Parts in stock beyond `rows` (the page shows the most valuable ones). */
  more: number;
  /**
   * Parts whose stock went below zero at a covered branch (fitted on a force-closed job card
   * before the goods arrived). Not in the stock value; `onHand` sums the negative levels only.
   */
  belowZero: { partId: string; partNumber: string; name: string; unit: string; onHand: string }[];
};

/** What a part's stock is worth, summed over its levels, in paise; null when it has no cost or price. */
function stockValue() {
  const atPrice = sql`${stockLevel.onHand} * ${part.purchasePrice}`;
  return STOCK_COST_ENABLED ? sql<string | null>`round(sum(coalesce(${stockLevel.value}, ${atPrice})))::bigint` : sql<string | null>`round(sum(${atPrice}))::bigint`;
}

/**
 * Parts on hand today at the covered branches, valued at what they cost on average, or at each part's
 * purchase price while STOCK_COST_ENABLED is off or a part hasn't moved since it was turned on.
 */
export async function stockReport(s: Scope, limit: number, q: DbOrTx = db): Promise<StockReport> {
  const onHand = sql<string>`sum(${stockLevel.onHand})`;
  const value = stockValue();
  const unitCost = STOCK_COST_ENABLED ? sql<string | null>`round(${value} / sum(${stockLevel.onHand}))::bigint` : sql<string | null>`${part.purchasePrice}`;
  const category = sql<string>`coalesce(nullif(trim(${part.category}), ''), 'Uncategorised')`;
  const where = and(eq(stockLevel.garageId, s.garageId), inArray(stockLevel.branchId, s.branchIds), eq(part.garageId, s.garageId), isNull(part.deletedAt), gt(stockLevel.onHand, "0"));
  const perPart = q
    .select({ partId: part.id, category: category.as("category"), value: value.as("value") })
    .from(stockLevel)
    .innerJoin(part, eq(part.id, stockLevel.partId))
    .where(where)
    .groupBy(part.id)
    .as("per_part");
  const [cats, rows, belowZero] = await Promise.all([
    q
      .select({
        category: perPart.category,
        parts: count(),
        value: sql<string>`coalesce(sum(${perPart.value}), 0)`,
        uncosted: sql<number>`count(*) filter (where ${perPart.value} is null)::int`,
      })
      .from(perPart)
      .groupBy(perPart.category)
      .orderBy(desc(sql`coalesce(sum(${perPart.value}), 0)`), perPart.category),
    q
      .select({ partId: part.id, partNumber: part.partNumber, name: part.name, category, unit: part.unit, onHand, unitCost, value })
      .from(stockLevel)
      .innerJoin(part, eq(part.id, stockLevel.partId))
      .where(where)
      .groupBy(part.id)
      .orderBy(sql`${value} desc nulls last`, part.name)
      .limit(limit),
    q
      .select({ partId: part.id, partNumber: part.partNumber, name: part.name, unit: part.unit, onHand })
      .from(stockLevel)
      .innerJoin(part, eq(part.id, stockLevel.partId))
      .where(and(eq(stockLevel.garageId, s.garageId), inArray(stockLevel.branchId, s.branchIds), eq(part.garageId, s.garageId), isNull(part.deletedAt), lt(stockLevel.onHand, "0")))
      .groupBy(part.id)
      .orderBy(onHand, part.name)
      .limit(limit),
  ]);
  const byCategory = cats.map((c) => ({ category: c.category, parts: c.parts, value: n(c.value), uncosted: c.uncosted }));
  const totals = byCategory.reduce((t, c) => ({ parts: t.parts + c.parts, value: t.value + c.value, uncosted: t.uncosted + c.uncosted }), { parts: 0, value: 0, uncosted: 0 });
  return {
    totals,
    byCategory,
    rows: rows.map((x) => ({ ...x, unitCost: x.unitCost === null ? null : n(x.unitCost), value: x.value === null ? null : n(x.value) })),
    more: Math.max(0, totals.parts - rows.length),
    belowZero,
  };
}

// ---------- Slow-moving parts ----------

export type SlowRow = {
  partId: string;
  partNumber: string;
  name: string;
  category: string;
  unit: string;
  onHand: string;
  /** When it was last fitted or sold; null when it never was. */
  lastUsedAt: Date | null;
  /** When stock first came in. */
  since: Date;
  /** Days since it was last used, or since it came in if it never was. */
  days: number;
  value: number | null;
};
export type SlowReport = {
  totals: { parts: number; value: number; uncosted: number };
  /** Everything in stock at the covered branches, to compare with. */
  stock: { parts: number; value: number };
  buckets: Record<IdleBucket, { parts: number; value: number }>;
  /** Most valuable first. */
  rows: SlowRow[];
};

/**
 * Parts in stock that nobody has used for SLOW_DAYS at the covered branches. Used means fitted on a
 * job card or sold over the counter: writing off, correcting, moving or returning stock isn't demand.
 * A part never used counts from when it first came in, so new stock isn't slow.
 */
export async function slowMovingReport(s: Scope, limit: number, q: DbOrTx = db): Promise<SlowReport> {
  const seen = q
    .select({
      partId: stockMovement.partId,
      lastUsedAt: sql<string | null>`max(${stockMovement.createdAt}) filter (where ${stockMovement.reason} in ('used_in_service', 'counter_sale'))`.as("last_used_at"),
      since: sql<string>`min(${stockMovement.createdAt}) filter (where ${stockMovement.quantity} > 0)`.as("since"),
    })
    .from(stockMovement)
    .where(and(eq(stockMovement.garageId, s.garageId), inArray(stockMovement.branchId, s.branchIds)))
    .groupBy(stockMovement.partId)
    .as("seen");
  const held = q
    .select({
      partId: part.id,
      partNumber: sql<string>`${part.partNumber}`.as("part_number"),
      name: sql<string>`${part.name}`.as("name"),
      category: sql<string>`coalesce(nullif(trim(${part.category}), ''), 'Uncategorised')`.as("category"),
      unit: sql<string>`${part.unit}`.as("unit"),
      onHand: sql<string>`sum(${stockLevel.onHand})`.as("held"),
      value: stockValue().as("worth"),
    })
    .from(stockLevel)
    .innerJoin(part, eq(part.id, stockLevel.partId))
    .where(and(eq(stockLevel.garageId, s.garageId), inArray(stockLevel.branchId, s.branchIds), eq(part.garageId, s.garageId), isNull(part.deletedAt), gt(stockLevel.onHand, "0")))
    .groupBy(part.id)
    .as("held");
  const days = sql<number>`floor(extract(epoch from (now() - coalesce(${seen.lastUsedAt}, ${seen.since}))) / 86400)::int`;
  const worth = (where: SQLWrapper) => sql<string>`coalesce(sum(${held.value}) filter (where ${where}), 0)`;
  const parts = (where: SQLWrapper) => sql<number>`count(*) filter (where ${where})::int`;
  const slow = sql`${days} >= ${SLOW_DAYS}`;
  const [d180, d365] = [sql`${days} >= ${SLOW_DAYS} and ${days} < 180`, sql`${days} >= 180 and ${days} < 365`];
  const more = sql`${days} >= 365`;
  const [[t], rows] = await Promise.all([
    q
      .select({
        allParts: count(),
        allValue: sql<string>`coalesce(sum(${held.value}), 0)`,
        parts: parts(slow),
        value: worth(slow),
        uncosted: parts(sql`${slow} and ${held.value} is null`),
        d180: parts(d180),
        d180Value: worth(d180),
        d365: parts(d365),
        d365Value: worth(d365),
        more: parts(more),
        moreValue: worth(more),
      })
      .from(held)
      .leftJoin(seen, eq(seen.partId, held.partId)),
    q
      .select({ partId: held.partId, partNumber: held.partNumber, name: held.name, category: held.category, unit: held.unit, onHand: held.onHand, value: held.value, lastUsedAt: seen.lastUsedAt, since: seen.since, days })
      .from(held)
      .innerJoin(seen, eq(seen.partId, held.partId))
      .where(slow)
      .orderBy(sql`${held.value} desc nulls last`, sql`${days} desc`, held.name)
      .limit(limit),
  ]);
  return {
    totals: { parts: t!.parts, value: n(t!.value), uncosted: t!.uncosted },
    stock: { parts: t!.allParts, value: n(t!.allValue) },
    buckets: {
      d180: { parts: t!.d180, value: n(t!.d180Value) },
      d365: { parts: t!.d365, value: n(t!.d365Value) },
      more: { parts: t!.more, value: n(t!.moreValue) },
    },
    rows: rows.map((r) => ({ ...r, lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt) : null, since: new Date(r.since), value: r.value === null ? null : n(r.value) })),
  };
}

// ---------- Job turnaround ----------

export type TurnaroundRow = {
  jobId: string;
  jobNumber: string;
  registrationNo: string;
  vehicle: string;
  customer: string;
  checkedInAt: Date;
  deliveredAt: Date;
  minutes: number;
};
export type TurnaroundReport = {
  totals: { jobs: number; avgMinutes: number | null; medianMinutes: number | null };
  buckets: Record<TurnaroundBucket, number>;
  /** Slowest first. */
  rows: TurnaroundRow[];
};

/** Visits delivered in the range, timed from check-in to delivery. */
export async function turnaroundReport(s: Scope, r: Range, limit: number, q: DbOrTx = db): Promise<TurnaroundReport> {
  const where = and(eq(job.garageId, s.garageId), inArray(job.branchId, s.branchIds), eq(job.stage, "delivered"), inRange(job.closedAt, r));
  const minutes = sql<string>`extract(epoch from (${job.closedAt} - ${job.checkedInAt})) / 60`;
  const [[agg], rows] = await Promise.all([
    q
      .select({
        jobs: count(),
        avg: sql<string | null>`avg(${minutes})`,
        median: sql<string | null>`percentile_cont(0.5) within group (order by ${minutes})`,
        d1: sql<number>`count(*) filter (where ${minutes} <= 1440)::int`,
        d3: sql<number>`count(*) filter (where ${minutes} > 1440 and ${minutes} <= 4320)::int`,
        d7: sql<number>`count(*) filter (where ${minutes} > 4320 and ${minutes} <= 10080)::int`,
        more: sql<number>`count(*) filter (where ${minutes} > 10080)::int`,
      })
      .from(job)
      .where(where),
    q
      .select({
        jobId: job.id,
        jobNumber: job.jobNumber,
        registrationNo: vehicle.registrationNo,
        vehicle: sql<string>`concat_ws(' ', ${vehicle.make}, ${vehicle.model}, ${vehicle.variant})`,
        customer: customer.name,
        checkedInAt: job.checkedInAt,
        deliveredAt: job.closedAt,
        minutes,
      })
      .from(job)
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .where(where)
      .orderBy(desc(minutes), job.jobNumber)
      .limit(limit),
  ]);
  const opt = (v: string | null | undefined) => (v === null || v === undefined ? null : Math.round(Number(v)));
  return {
    totals: { jobs: agg?.jobs ?? 0, avgMinutes: opt(agg?.avg), medianMinutes: opt(agg?.median) },
    buckets: { d1: agg?.d1 ?? 0, d3: agg?.d3 ?? 0, d7: agg?.d7 ?? 0, more: agg?.more ?? 0 },
    // where() keeps only delivered visits closed in the range, so closedAt is set.
    rows: rows.map((x) => ({ ...x, deliveredAt: x.deliveredAt!, minutes: Math.round(Number(x.minutes)) })),
  };
}
