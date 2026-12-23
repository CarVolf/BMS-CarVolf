import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { branch, customer, garage, invoice, job, jobEvent, payment, paymentAllocation, user, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { billClearedSql, mainInvoice } from "../delivery/release";
import { requireModule } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { balanceOf, todayIST } from "../invoices/billing";
import { balanceSql, balanceSum, owedBy } from "../invoices/dues";
import { letterhead } from "../../server/documents/letterhead";
import { AGE_BUCKETS, ageBucket, bucketBounds, daysPastDue, lastMonths, periodRange, type AgeBucket, type Period } from "./periods";
import type { PayableInvoice } from "./schemas";
import type { PaymentMethod } from "./service";

/*
 * Payments & Outstanding reads. Scoped to the signed-in garage and the active branch; pages pass
 * requireModule("payments") first. Months, "today" and ageing use India-time dates.
 */

/**
 * IST midnight of a "YYYY-MM-DD" date as a timestamptz. Comparing the raw column against it gives the
 * same rows as comparing the column's IST date, and lets the (garage_id, received_at/issued_at)
 * indexes apply.
 */
const istStart = (d: string) => sql`(${d}::date::timestamp at time zone 'Asia/Kolkata')`;
const istNextDay = (d: string) => sql`((${d}::date + 1)::timestamp at time zone 'Asia/Kolkata')`;
const inRange = (col: SQLWrapper, r: { from: string; to: string }) => sql`${col} >= ${istStart(r.from)} and ${col} < ${istStart(r.to)}`;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

// ---------- Awaiting Payment ----------

export type AwaitingPaymentRow = {
  jobId: string;
  jobNumber: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  vehicle: string;
  registrationNo: string;
  woNumber: string | null;
  completedAt: string | null;
  invoice: { id: string; number: string | null; status: "draft" | "issued"; total: number; amountPaid: number; dueDate: string | null; payLater: boolean } | null;
};

/**
 * Vehicles held for payment at the active branch: the Job Card is completed (visit Ready
 * for Delivery) but the bill isn't cleared (issued and paid in full, or Pay Later). They move to
 * Ready to Deliver once it is. Oldest first, so the longest wait is at the top.
 */
export async function listAwaitingPayment() {
  const ctx = await requireModule("payments");
  const g = ctx.garage.id;
  const completedAt = sql<Date | null>`(select max(${jobEvent.createdAt}) from ${jobEvent} where ${jobEvent.jobId} = "job"."id" and ${jobEvent.garageId} = "job"."garage_id" and ${jobEvent.type} = 'stage_changed' and ${jobEvent.data}->>'to' = 'ready_for_delivery')`;
  const rows = await db
    .select({
      jobId: job.id,
      jobNumber: job.jobNumber,
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      completedAt,
    })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .where(and(eq(job.garageId, g), eq(job.branchId, ctx.branch.id), eq(job.stage, "ready_for_delivery"), sql`not ${billClearedSql}`))
    .orderBy(byLastActivity(), asc(job.jobNumber))
    .limit(200);

  const jobIds = rows.map((r) => r.jobId);
  const [invoices, sheets] = jobIds.length
    ? await Promise.all([
        db
          .select({ id: invoice.id, jobId: invoice.jobId, payer: invoice.payer, paymentStatus: invoice.paymentStatus, number: invoice.number, status: invoice.status, total: invoice.total, amountPaid: invoice.amountPaid, dueDate: invoice.dueDate, payLater: invoice.payLater })
          .from(invoice)
          .where(and(eq(invoice.garageId, g), inArray(invoice.jobId, jobIds), ne(invoice.status, "void")))
          .orderBy(sql`(${invoice.status} = 'issued') desc`, desc(invoice.createdAt)),
        db
          .select({ jobId: workOrder.jobId, number: workOrder.number })
          .from(workOrder)
          .where(and(eq(workOrder.garageId, g), inArray(workOrder.jobId, jobIds)))
          .orderBy(desc(workOrder.createdAt)),
      ])
    : [[], []];
  const first = <T extends { jobId: string | null }>(list: T[]) => {
    const m = new Map<string, T>();
    for (const x of list) if (x.jobId && !m.has(x.jobId)) m.set(x.jobId, x);
    return m;
  };
  const woByJob = first(sheets);

  return rows.map((r): AwaitingPaymentRow => {
    const inv = mainInvoice(invoices.filter((i) => i.jobId === r.jobId));
    return {
      jobId: r.jobId,
      jobNumber: r.jobNumber,
      customerId: r.customerId,
      customerName: r.customerName,
      customerPhone: r.customerPhone,
      vehicle: `${r.make} ${r.model}`,
      registrationNo: r.registrationNo,
      woNumber: woByJob.get(r.jobId)?.number ?? null,
      completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
      invoice: inv && inv.status !== "void" ? { id: inv.id, number: inv.number, status: inv.status, total: inv.total, amountPaid: inv.amountPaid, dueDate: inv.dueDate, payLater: inv.payLater } : null,
    };
  });
}

// ---------- Collections ----------

export async function collectionsOverview(period: Period) {
  const ctx = await requireModule("payments");
  const g = ctx.garage.id;
  const today = todayIST();
  const range = periodRange(period, today);
  const months = lastMonths(today, 6);
  const received = and(eq(payment.garageId, g), eq(payment.branchId, ctx.branch.id), eq(payment.status, "received"));
  // Customers' invoices: insurers pay on their own terms and have their own figures.
  const issued = and(eq(invoice.garageId, g), eq(invoice.branchId, ctx.branch.id), eq(invoice.status, "issued"), eq(invoice.payer, "customer"));

  const [[collected], [todayRow], [rate], [pending], trend, methods, recent] = await Promise.all([
    db.select({ value: sql<string>`coalesce(sum(${payment.amount}), 0)`, n: count() }).from(payment).where(and(received, inRange(payment.receivedAt, range))),
    db.select({ value: sql<string>`coalesce(sum(${payment.amount}), 0)`, n: count() }).from(payment).where(and(received, sql`${payment.receivedAt} >= ${istStart(today)} and ${payment.receivedAt} < ${istNextDay(today)}`)),
    // Collection rate: of the invoices issued in the period, how much has been paid.
    db
      .select({ issued: sql<string>`coalesce(sum(${invoice.total}), 0)`, paid: sql<string>`coalesce(sum(${invoice.amountPaid}), 0)` })
      .from(invoice)
      .where(and(issued, inRange(invoice.issuedAt, range))),
    db
      .select({ value: balanceSum, n: count() })
      .from(invoice)
      .where(and(eq(invoice.garageId, g), eq(invoice.branchId, ctx.branch.id), owedBy("customer"))),
    db
      .select({ month: sql<string>`to_char(${payment.receivedAt} at time zone 'Asia/Kolkata', 'YYYY-MM')`, value: sql<string>`sum(${payment.amount})` })
      .from(payment)
      .where(and(received, sql`${payment.receivedAt} >= ${istStart(`${months[0]}-01`)}`))
      .groupBy(sql`1`),
    db
      .select({ method: payment.method, value: sql<string>`sum(${payment.amount})`, n: count() })
      .from(payment)
      .where(and(received, inRange(payment.receivedAt, range)))
      .groupBy(payment.method)
      .orderBy(sql`2 desc`),
    db
      .select({
        id: payment.id,
        receiptNumber: payment.receiptNumber,
        method: payment.method,
        reference: payment.reference,
        amount: payment.amount,
        receivedAt: payment.receivedAt,
        customerName: customer.name,
        invoices: sql<string[]>`array(select ${invoice.number} from ${paymentAllocation} join ${invoice} on ${invoice.id} = ${paymentAllocation.invoiceId} where ${paymentAllocation.paymentId} = ${payment.id} order by ${invoice.number})`,
      })
      .from(payment)
      .innerJoin(customer, eq(customer.id, payment.customerId))
      .where(received)
      .orderBy(desc(payment.receivedAt), desc(payment.id))
      .limit(10),
  ]);
  const byMonth = new Map(trend.map((t) => [t.month, Number(t.value)]));
  const issuedValue = Number(rate!.issued);
  return {
    range,
    collected: { value: Number(collected!.value), n: collected!.n },
    today: { value: Number(todayRow!.value), n: todayRow!.n },
    rate: issuedValue > 0 ? Math.round((Number(rate!.paid) / issuedValue) * 1000) / 10 : null,
    issuedValue,
    pending: { value: Number(pending!.value), n: pending!.n },
    trend: months.map((m) => ({ month: m, value: byMonth.get(m) ?? 0 })),
    methods: methods.map((m) => ({ method: m.method as PaymentMethod, value: Number(m.value), n: m.n })),
    recent,
  };
}

// ---------- Outstanding ----------

export const OUTSTANDING_SORT = ["due", "amount", "customer"] as const;

export type OutstandingRow = {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  vehicle: string | null;
  registrationNo: string | null;
  dueDate: string | null;
  daysOverdue: number;
  bucket: AgeBucket;
  total: number;
  amountPaid: number;
  due: number;
  payLater: boolean;
};

const daysOver = (today: string) => sql<number>`(${today}::date - coalesce(${invoice.dueDate}, ${today}::date))`;

function outstandingWhere(garageId: string, branchId: string, today: string, opts: { q?: string; age?: string } = {}): SQL {
  const q = opts.q?.trim();
  const digits = q?.replace(/\D/g, "") ?? "";
  const search = q
    ? or(ilike(invoice.number, `%${q}%`), ilike(invoice.customerName, `%${q}%`), digits.length >= 3 ? ilike(customer.phone, `%${digits}%`) : undefined, ilike(vehicle.registrationNo, `%${q}%`))
    : undefined;
  let age: SQL | undefined;
  if (opts.age && (AGE_BUCKETS as readonly string[]).includes(opts.age)) {
    const b = bucketBounds(opts.age as AgeBucket);
    age = and(b.min != null ? sql`${daysOver(today)} >= ${b.min}` : undefined, b.max != null ? sql`${daysOver(today)} <= ${b.max}` : undefined);
  }
  return and(
    eq(invoice.garageId, garageId),
    eq(invoice.branchId, branchId),
    owedBy("customer"),
    search,
    age,
  )!;
}

function outstandingSelect() {
  return db
    .select({
      id: invoice.id,
      number: invoice.number,
      customerId: invoice.customerId,
      customerName: invoice.customerName,
      customerPhone: customer.phone,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      dueDate: invoice.dueDate,
      total: invoice.total,
      amountPaid: invoice.amountPaid,
      payLater: invoice.payLater,
    })
    .from(invoice)
    .innerJoin(customer, eq(customer.id, invoice.customerId))
    .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId));
}

function toRow(r: Awaited<ReturnType<ReturnType<typeof outstandingSelect>["where"]>>[number], today: string): OutstandingRow {
  const days = daysPastDue(r.dueDate, today);
  return {
    id: r.id,
    number: r.number ?? "",
    customerId: r.customerId,
    customerName: r.customerName,
    customerPhone: r.customerPhone,
    vehicle: r.make ? `${r.make} ${r.model}` : null,
    registrationNo: r.registrationNo,
    dueDate: r.dueDate,
    daysOverdue: Math.max(days, 0),
    bucket: ageBucket(days),
    total: r.total,
    amountPaid: r.amountPaid,
    due: balanceOf(r),
    payLater: r.payLater,
  };
}

/** Issued invoices with money due at the active branch, oldest due date first, plus ageing totals. */
export async function listOutstanding(params: ListParams, filters: { age?: string } = {}) {
  const ctx = await requireModule("payments");
  const g = ctx.garage.id;
  const today = todayIST();
  const where = outstandingWhere(g, ctx.branch.id, today, { q: params.q, age: filters.age });
  const sortCol = { due: sql`${invoice.dueDate}`, amount: balanceSql, customer: sql`${invoice.customerName}` }[params.sort?.field ?? "due"] ?? sql`${invoice.dueDate}`;
  const order = params.sort?.dir === "desc" ? sql`${sortCol} desc nulls last` : sql`${sortCol} asc nulls last`;

  const [rows, [{ total }], buckets] = await Promise.all([
    outstandingSelect().where(where).orderBy(order, asc(invoice.number)).limit(params.size).offset(offsetOf(params)),
    db.select({ total: count() }).from(invoice).innerJoin(customer, eq(customer.id, invoice.customerId)).leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId)).where(where),
    db
      .select({
        bucket: sql<AgeBucket>`case when ${daysOver(today)} <= 30 then '0-30' when ${daysOver(today)} <= 60 then '31-60' when ${daysOver(today)} <= 90 then '61-90' else '90+' end`,
        value: balanceSum,
        n: count(),
      })
      .from(invoice)
      .where(outstandingWhere(g, ctx.branch.id, today))
      .groupBy(sql`1`),
  ]);
  const byBucket = new Map(buckets.map((b) => [b.bucket, { value: Number(b.value), n: b.n }]));

  // Collect lists every open invoice of the customer, garage-wide.
  const customerIds = [...new Set(rows.map((r) => r.customerId))];
  const open = customerIds.length
    ? await db
        .select({ id: invoice.id, customerId: invoice.customerId, number: invoice.number, total: invoice.total, amountPaid: invoice.amountPaid, dueDate: invoice.dueDate, payLater: invoice.payLater })
        .from(invoice)
        .where(and(eq(invoice.garageId, g), inArray(invoice.customerId, customerIds), owedBy("customer")))
        .orderBy(sql`${invoice.dueDate} asc nulls last`, asc(invoice.number))
    : [];
  const payables: Record<string, PayableInvoice[]> = {};
  for (const o of open) (payables[o.customerId] ??= []).push({ id: o.id, number: o.number ?? "", total: o.total, amountPaid: o.amountPaid, dueDate: o.dueDate, payLater: o.payLater });

  return {
    rows: rows.map((r) => toRow(r, today)),
    total,
    ageing: AGE_BUCKETS.map((b) => ({ bucket: b, ...(byBucket.get(b) ?? { value: 0, n: 0 }) })),
    payables,
  };
}

/**
 * Every outstanding invoice at a branch, for the CSV export. Takes the garage and branch from a
 * caller that has already passed assertCan("payments", "export").
 */
export async function outstandingForExport(garageId: string, branchId: string, today = todayIST()): Promise<OutstandingRow[]> {
  const rows = await outstandingSelect()
    .where(outstandingWhere(garageId, branchId, today))
    .orderBy(sql`${invoice.dueDate} asc nulls last`, asc(invoice.number))
    .limit(10_000);
  return rows.map((r) => toRow(r, today));
}

// ---------- Receipt ----------

export type ReceiptDetail = NonNullable<Awaited<ReturnType<typeof getReceipt>>>;

export async function getReceipt(id: string) {
  const ctx = await requireModule("payments");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({
      payment,
      customerName: customer.name,
      customerCode: customer.code,
      customerPhone: customer.phone,
      receivedByName: user.name,
      branchName: branch.name,
      garageName: garage.name,
    })
    .from(payment)
    .innerJoin(customer, eq(customer.id, payment.customerId))
    .innerJoin(branch, eq(branch.id, payment.branchId))
    .innerJoin(garage, eq(garage.id, payment.garageId))
    .leftJoin(user, eq(user.id, payment.receivedBy))
    .where(and(eq(payment.id, id), eq(payment.garageId, g)));
  if (!row) return null;
  const allocations = await db
    .select({
      invoiceId: invoice.id,
      number: invoice.number,
      kind: invoice.kind,
      issuedAt: invoice.issuedAt,
      total: invoice.total,
      amountPaid: invoice.amountPaid,
      amount: paymentAllocation.amount,
      registrationNo: vehicle.registrationNo,
    })
    .from(paymentAllocation)
    .innerJoin(invoice, eq(invoice.id, paymentAllocation.invoiceId))
    .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId))
    .where(and(eq(paymentAllocation.paymentId, row.payment.id), eq(invoice.garageId, g)))
    .orderBy(asc(invoice.number));
  const print = await letterhead(g, row.payment.branchId);
  return { ...row, allocations, print };
}
