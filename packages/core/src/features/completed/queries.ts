import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../server/db";
import {
  customer,
  delivery,
  estimate,
  gatePass,
  inspection,
  invoice,
  job,
  part,
  payment,
  paymentAllocation,
  staff,
  vehicle,
  workOrder,
  workOrderLine,
} from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../server/db/types";
import { getJobSummary, getJobTimeline } from "../jobs/queries";
import { balanceOf, todayIST } from "../invoices/billing";
import { registrationKey } from "../../lib/numbering";
import { offsetOf, type ListParams } from "../../lib/list-params";
import type { CompletedFilters, PaymentState } from "./schemas";

/*
 * Reads for Completed Jobs: delivered visits at the active branch with their issued-invoice
 * totals. Callers pass the garage and branch from a page or handler that has passed
 * requireModule/assertCan("completed"). Every query filters by garage.
 */

const isUuid = (v: string | undefined): v is string => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const num = (v: unknown) => Number(v ?? 0);

const ofCustomer = sql`${invoice.payer} = 'customer'`;

/**
 * Issued invoices (tax invoices and payment memos) summed per job, all of them and the customer's own, for the branch's delivered jobs
 * only: the set joins on exactly those jobs, so summing other branches' invoices was wasted work.
 */
function invoiceTotals(q: DbOrTx, garageId: string, branchId: string) {
  return q
    .select({
      jobId: invoice.jobId,
      total: sql<string>`sum(${invoice.total})`.as("inv_total"),
      /** What the customer was billed and has paid. An insurer's part counts as revenue, not as their debt. */
      billed: sql<string>`coalesce(sum(${invoice.total}) filter (where ${ofCustomer}), 0)`.as("inv_billed"),
      paid: sql<string>`coalesce(sum(${invoice.amountPaid}) filter (where ${ofCustomer}), 0)`.as("inv_paid"),
      overdue: sql<boolean>`bool_or(${ofCustomer} and ${invoice.paymentStatus} <> 'paid' and ${invoice.dueDate} < ${todayIST()}::date)`.as("inv_overdue"),
      numbers: sql<string>`string_agg(${invoice.number}, ', ' order by ${invoice.issuedAt})`.as("inv_numbers"),
    })
    .from(invoice)
    .where(
      and(
        eq(invoice.garageId, garageId),
        eq(invoice.status, "issued"),
        inArray(
          invoice.jobId,
          q.select({ id: job.id }).from(job).where(and(eq(job.garageId, garageId), eq(job.branchId, branchId), eq(job.stage, "delivered"))),
        ),
      ),
    )
    .groupBy(invoice.jobId)
    .as("inv");
}

/** Delivered visits at the branch matching the filters, with issued-invoice totals, as a subquery. */
function completedSet(q: DbOrTx, garageId: string, branchId: string, f: CompletedFilters, withSearch = true) {
  const inv = invoiceTotals(q, garageId, branchId);
  const completedAt = sql`coalesce(${delivery.deliveredAt}, ${job.closedAt}, ${job.updatedAt})`;
  const state = sql`case
    when ${inv.jobId} is null then 'not_invoiced'
    when ${inv.billed} - ${inv.paid} <= 0 then 'paid'
    when ${inv.overdue} then 'overdue'
    when ${inv.paid} > 0 then 'partial'
    else 'unpaid' end`;

  const term = withSearch ? f.q : undefined;
  const key = term ? registrationKey(term) : "";
  const digits = term ? term.replace(/\D/g, "") : "";
  const where = and(
    eq(job.garageId, garageId),
    eq(job.branchId, branchId),
    eq(job.stage, "delivered"),
    f.year
      ? sql`${completedAt} >= make_timestamptz(${f.year}, 1, 1, 0, 0, 0, 'Asia/Kolkata') and ${completedAt} < make_timestamptz(${f.year + 1}, 1, 1, 0, 0, 0, 'Asia/Kolkata')`
      : undefined,
    f.technician ? sql`exists (select 1 from work_order wo where wo.job_id = ${job.id} and wo.garage_id = ${garageId} and wo.engineer_staff_id = ${f.technician})` : undefined,
    f.payment ? sql`(${state}) = ${f.payment}` : undefined,
    term
      ? or(
          ilike(job.jobNumber, `%${term}%`),
          ilike(customer.name, `%${term}%`),
          key ? ilike(vehicle.registrationKey, `%${key}%`) : undefined,
          digits.length >= 3 ? ilike(customer.phone, `%${digits}%`) : undefined,
        )
      : undefined,
  );

  return q
    .select({
      id: job.id,
      jobNumber: job.jobNumber,
      completedAt: sql<Date | string>`${completedAt}`.as("completed_at"),
      customerId: sql<string>`${customer.id}`.as("customer_id"),
      customer: sql<string>`${customer.name}`.as("customer_name"),
      phone: customer.phone,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      technician: sql<string | null>`(select s.name from work_order wo join staff s on s.id = wo.engineer_staff_id
        where wo.job_id = ${job.id} and wo.garage_id = ${garageId}
        order by (wo.status in ('rwr', 'cancelled')), wo.created_at desc limit 1)`.as("technician"),
      invoiceNumbers: sql<string | null>`${inv.numbers}`.as("invoice_numbers"),
      total: sql<string>`coalesce(${inv.total}, 0)::bigint`.as("total"),
      billed: sql<string>`coalesce(${inv.billed}, 0)::bigint`.as("billed"),
      paid: sql<string>`coalesce(${inv.paid}, 0)::bigint`.as("paid"),
      paymentState: sql<PaymentState>`${state}`.as("payment_state"),
    })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, garageId)))
    .leftJoin(inv, eq(inv.jobId, job.id))
    .where(where)
    .as("c");
}

export type CompletedRow = {
  id: string;
  jobNumber: string;
  completedAt: string;
  customerId: string;
  customer: string;
  phone: string;
  vehicle: string;
  registrationNo: string;
  technician: string | null;
  invoiceNumbers: string | null;
  /** Every issued invoice of the visit. */
  total: number;
  /** By the customer, and what they still owe. */
  paid: number;
  balance: number;
  paymentState: PaymentState;
};

type SetRow = { [K in keyof ReturnType<typeof completedSet>["_"]["selectedFields"]]: unknown };
function toRow(r: SetRow): CompletedRow {
  const total = num(r.total);
  const paid = num(r.paid);
  return {
    id: r.id as string,
    jobNumber: r.jobNumber as string,
    completedAt: new Date(r.completedAt as string).toISOString(),
    customerId: r.customerId as string,
    customer: r.customer as string,
    phone: r.phone as string,
    vehicle: `${r.make} ${r.model}`,
    registrationNo: r.registrationNo as string,
    technician: (r.technician as string | null) ?? null,
    invoiceNumbers: (r.invoiceNumbers as string | null) ?? null,
    total,
    paid,
    balance: num(r.billed) - paid,
    paymentState: r.paymentState as PaymentState,
  };
}

export async function listCompleted(garageId: string, branchId: string, f: CompletedFilters, params: Pick<ListParams, "page" | "size">, q: DbOrTx = db) {
  const c = completedSet(q, garageId, branchId, f);
  const [rows, [counted]] = await Promise.all([
    q
      .select()
      .from(c)
      .orderBy(desc(c.completedAt), asc(c.id))
      .limit(params.size)
      .offset(offsetOf({ page: params.page, size: params.size })),
    q.select({ total: count() }).from(c),
  ]);
  return { rows: rows.map(toRow), total: num(counted?.total) };
}

export const COMPLETED_EXPORT_LIMIT = 5000;
export async function completedForExport(garageId: string, branchId: string, f: CompletedFilters, q: DbOrTx = db): Promise<CompletedRow[]> {
  const c = completedSet(q, garageId, branchId, f);
  const rows = await q.select().from(c).orderBy(desc(c.completedAt), asc(c.id)).limit(COMPLETED_EXPORT_LIMIT);
  return rows.map(toRow);
}

export type CompletedStats = {
  completed: number;
  revenue: number;
  topVisitor: { name: string; visits: number } | null;
  topSpender: { name: string; spent: number } | null;
};

/** Completed · Revenue (issued invoice totals) · Top Visiting · Top Spending, for the filters (search aside). */
export async function completedStats(garageId: string, branchId: string, f: CompletedFilters, q: DbOrTx = db): Promise<CompletedStats> {
  const c = completedSet(q, garageId, branchId, f, false);
  // One pass over the set: group per customer once, then read the totals and both leaders from the
  // groups (three separate queries each rebuilt the whole set). Ties break as before: the other
  // figure descending, then name.
  const groups = q
    .select({
      name: sql<string>`${c.customer}`.as("g_name"),
      visits: sql<number>`count(*)`.as("g_visits"),
      spent: sql<number>`coalesce(sum(${c.billed}), 0)::bigint`.as("g_spent"),
      revenue: sql<number>`coalesce(sum(${c.total}), 0)::bigint`.as("g_revenue"),
    })
    .from(c)
    .groupBy(c.customerId, c.customer)
    .as("g");
  const [row] = await q
    .select({
      completed: sql<string | null>`sum(${groups.visits})`,
      revenue: sql<string | null>`sum(${groups.revenue})`,
      visitor: sql<[string, number, number] | null>`(array_agg(json_build_array(${groups.name}, ${groups.visits}, ${groups.spent}) order by ${groups.visits} desc, ${groups.spent} desc, ${groups.name} asc))[1]`,
      spender: sql<[string, number, number] | null>`(array_agg(json_build_array(${groups.name}, ${groups.visits}, ${groups.spent}) order by ${groups.spent} desc, ${groups.visits} desc, ${groups.name} asc))[1]`,
    })
    .from(groups);
  const visitor = row?.visitor ?? null;
  const spender = row?.spender ?? null;
  return {
    completed: num(row?.completed),
    revenue: num(row?.revenue),
    topVisitor: visitor ? { name: String(visitor[0]), visits: num(visitor[1]) } : null,
    topSpender: spender && num(spender[2]) > 0 ? { name: String(spender[0]), spent: num(spender[2]) } : null,
  };
}

/** Filter options: years with deliveries (plus this one) and engineers on job cards. */
export async function completedFilterOptions(garageId: string, branchId: string, currentYear: number) {
  const completedAt = sql`coalesce(${delivery.deliveredAt}, ${job.closedAt}, ${job.updatedAt})`;
  const [years, technicians] = await Promise.all([
    db
      .selectDistinct({ year: sql<number>`extract(year from (${completedAt} at time zone 'Asia/Kolkata'))::int`.mapWith(Number) })
      .from(job)
      .leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, garageId)))
      .where(and(eq(job.garageId, garageId), eq(job.branchId, branchId), eq(job.stage, "delivered"))),
    db
      .selectDistinct({ value: staff.id, label: staff.name })
      .from(workOrder)
      .innerJoin(staff, eq(staff.id, workOrder.engineerStaffId))
      .where(and(eq(workOrder.garageId, garageId), eq(staff.garageId, garageId)))
      .orderBy(asc(staff.name), asc(staff.id)),
  ]);
  const ys = [...new Set([currentYear, ...years.map((y) => y.year)])].sort((a, b) => b - a);
  return { years: ys, technicians };
}

/** One delivered visit with its job card lines, documents, invoices and payments. */
export async function getCompletedJob(garageId: string, branchIds: string[], jobId: string, q: DbOrTx = db) {
  if (!isUuid(jobId)) return null;
  const summary = await getJobSummary(garageId, jobId);
  if (!summary || summary.stage !== "delivered" || !branchIds.includes(summary.branchId)) return null;

  const [sheets, inspections, estimates, invoices, [handover], timeline] = await Promise.all([
    q
      .select({ id: workOrder.id, number: workOrder.number, status: workOrder.status, completedAt: workOrder.completedAt, engineer: staff.name })
      .from(workOrder)
      .leftJoin(staff, eq(staff.id, workOrder.engineerStaffId))
      .where(and(eq(workOrder.garageId, garageId), eq(workOrder.jobId, jobId)))
      .orderBy(asc(workOrder.createdAt)),
    q
      .select({ id: inspection.id, number: inspection.number, status: inspection.status, at: inspection.createdAt })
      .from(inspection)
      .where(and(eq(inspection.garageId, garageId), eq(inspection.jobId, jobId)))
      .orderBy(asc(inspection.createdAt)),
    q
      .select({ id: estimate.id, number: estimate.number, version: estimate.version, status: estimate.status, total: estimate.total, at: estimate.createdAt })
      .from(estimate)
      .where(and(eq(estimate.garageId, garageId), eq(estimate.jobId, jobId), eq(estimate.isCurrent, true))),
    q
      .select({
        id: invoice.id,
        payer: invoice.payer,
        number: invoice.number,
        kind: invoice.kind,
        status: invoice.status,
        paymentStatus: invoice.paymentStatus,
        total: invoice.total,
        amountPaid: invoice.amountPaid,
        dueDate: invoice.dueDate,
        payLater: invoice.payLater,
        issuedAt: invoice.issuedAt,
      })
      .from(invoice)
      .where(and(eq(invoice.garageId, garageId), eq(invoice.jobId, jobId), inArray(invoice.status, ["issued", "void"])))
      .orderBy(asc(invoice.issuedAt), asc(invoice.payer)),
    q
      .select({ deliveryId: delivery.id, deliveredAt: delivery.deliveredAt, gatePass: gatePass.number })
      .from(delivery)
      .leftJoin(gatePass, and(eq(gatePass.deliveryId, delivery.id), eq(gatePass.garageId, garageId), isNull(gatePass.revokedAt)))
      .where(and(eq(delivery.garageId, garageId), eq(delivery.jobId, jobId)))
      .orderBy(desc(gatePass.createdAt))
      .limit(1),
    getJobTimeline(garageId, jobId, 50),
  ]);

  const activeSheets = sheets.filter((s) => s.status !== "rwr" && s.status !== "cancelled");
  const issued = invoices.filter((i) => i.status === "issued");
  const [lines, payments] = await Promise.all([
    activeSheets.length
      ? q
          .select({
            id: workOrderLine.id,
            kind: workOrderLine.kind,
            description: workOrderLine.description,
            quantity: workOrderLine.quantity,
            unit: workOrderLine.unit,
            unitPrice: workOrderLine.unitPrice,
            total: workOrderLine.total,
            underWarranty: workOrderLine.underWarranty,
            partNumber: part.partNumber,
          })
          .from(workOrderLine)
          .leftJoin(part, and(eq(part.id, workOrderLine.partId), eq(part.garageId, garageId)))
          .where(
            inArray(
              workOrderLine.workOrderId,
              activeSheets.map((s) => s.id),
            ),
          )
          .orderBy(asc(workOrderLine.workOrderId), asc(workOrderLine.sortOrder))
      : Promise.resolve([]),
    issued.length || invoices.length
      ? q
          .select({
            id: paymentAllocation.id,
            receiptNumber: payment.receiptNumber,
            method: payment.method,
            status: payment.status,
            receivedAt: payment.receivedAt,
            reference: payment.reference,
            amount: paymentAllocation.amount,
            invoiceNumber: invoice.number,
          })
          .from(paymentAllocation)
          .innerJoin(payment, eq(payment.id, paymentAllocation.paymentId))
          .innerJoin(invoice, eq(invoice.id, paymentAllocation.invoiceId))
          .where(and(eq(payment.garageId, garageId), eq(invoice.garageId, garageId), eq(invoice.jobId, jobId)))
          .orderBy(asc(payment.receivedAt))
      : Promise.resolve([]),
  ]);

  const theirs = issued.filter((i) => i.payer === "customer");
  const total = issued.reduce((s, i) => s + i.total, 0);
  const paid = theirs.reduce((s, i) => s + i.amountPaid, 0);
  return {
    job: summary,
    sheets,
    inspections,
    estimates,
    invoices,
    delivery: handover ?? null,
    lines,
    payments,
    timeline,
    // Billed to everyone; paid and still owed by the customer.
    totals: { total, paid, balance: theirs.reduce((s, i) => s + balanceOf(i), 0) },
    payable: theirs
      .filter((i) => balanceOf(i) > 0 && i.number)
      .map((i) => ({ id: i.id, number: i.number!, total: i.total, amountPaid: i.amountPaid, dueDate: i.dueDate, payLater: i.payLater })),
  };
}
export type CompletedJobDetail = NonNullable<Awaited<ReturnType<typeof getCompletedJob>>>;
