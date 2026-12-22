import "server-only";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "../../server/db";
import { activityLog, invoice, job, jobEvent, jobRating, part, payment, purchaseOrder, qcCheck, staff, workOrder } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../server/db/types";
import { lastMonths } from "../payments/periods";
import { stockReport } from "../reports/queries";
import type { EngineerRow } from "./periods";
import { RECENT_ACTIVITY_LIMIT } from "../../lib/activity";

/*
 * Overview reads. Every function takes the garage and the branches to cover from a caller that
 * has already passed requireModule("dashboard") / assertCan("dashboard", "export") and checked
 * the branches against ctx.branches. Aggregates run in SQL; dates are India time.
 */

export type Scope = { garageId: string; branchIds: string[] };
export type Range = { from: string; to: string };

/** IST midnight of a "YYYY-MM-DD" date as a timestamptz, so the column's index still applies. */
const istStart = (d: string) => sql`(${d}::date::timestamp at time zone 'Asia/Kolkata')`;
const inRange = (col: SQLWrapper, r: Range) => sql`${col} >= ${istStart(r.from)} and ${col} < ${istStart(r.to)}`;
const istMonth = (col: SQLWrapper) => sql<string>`to_char(${col} at time zone 'Asia/Kolkata', 'YYYY-MM')`;

export const OPEN_SHEET = ["received", "in_progress", "awaiting_parts", "paused", "awaiting_qc"] as const;
/** Visit stages counted as "in the workshop", in journey order. */
export const WORKSHOP_STAGES = ["checked_in", "inspection", "estimate", "in_service", "quality_check", "ready_for_delivery"] as const;
export type WorkshopStage = (typeof WORKSHOP_STAGES)[number];

// ---------- Headline numbers ----------

export type Headline = {
  revenue: { value: number; invoices: number };
  activeJobs: { value: number; awaitingParts: number };
  workshop: { value: number; ready: number; byStage: { stage: WorkshopStage; n: number }[] };
  pending: { value: number; invoices: number; overdue: number };
};

export async function headline(s: Scope, range: Range, today: string, q: DbOrTx = db): Promise<Headline> {
  const [[rev], [sheets], stages, [due]] = await Promise.all([
    q
      .select({ value: sql<string>`coalesce(sum(${invoice.total}), 0)`, n: count() })
      .from(invoice)
      .where(and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.status, "issued"), inRange(invoice.issuedAt, range))),
    q
      .select({
        active: sql<number>`count(*) filter (where ${workOrder.status} in ('received','in_progress','awaiting_parts','paused','awaiting_qc'))::int`,
        awaitingParts: sql<number>`count(*) filter (where ${workOrder.status} = 'awaiting_parts')::int`,
      })
      .from(workOrder)
      .innerJoin(job, eq(job.id, workOrder.jobId))
      .where(and(eq(workOrder.garageId, s.garageId), inArray(job.branchId, s.branchIds), inArray(workOrder.status, [...OPEN_SHEET]))),
    q
      .select({ stage: job.stage, n: count() })
      .from(job)
      .where(and(eq(job.garageId, s.garageId), inArray(job.branchId, s.branchIds), inArray(job.stage, [...WORKSHOP_STAGES])))
      .groupBy(job.stage),
    q
      .select({
        value: sql<string>`coalesce(sum(${invoice.total} - ${invoice.amountPaid}), 0)`,
        n: count(),
        overdue: sql<number>`count(*) filter (where ${invoice.dueDate} < ${today}::date)::int`,
      })
      .from(invoice)
      .where(and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.status, "issued"), gt(sql`${invoice.total} - ${invoice.amountPaid}`, 0))),
  ]);
  const byStage = new Map(stages.map((r) => [r.stage, r.n]));
  const stageCounts = WORKSHOP_STAGES.map((stage) => ({ stage, n: byStage.get(stage) ?? 0 }));
  return {
    revenue: { value: Number(rev?.value ?? 0), invoices: rev?.n ?? 0 },
    activeJobs: { value: sheets?.active ?? 0, awaitingParts: sheets?.awaitingParts ?? 0 },
    workshop: { value: stageCounts.reduce((t, r) => t + r.n, 0), ready: byStage.get("ready_for_delivery") ?? 0, byStage: stageCounts },
    pending: { value: Number(due?.value ?? 0), invoices: due?.n ?? 0, overdue: due?.overdue ?? 0 },
  };
}

// ---------- Inventory ----------

/** `low`: parts to reorder. Garages that don't count stock have no levels or value: parts marked out of stock, and null. */
export type InventoryFigures = { tracked: boolean; low: number; value: number | null; orders: number };

/** Inventory's figures: parts at or below reorder level at any of the branches (the low-stock alert's rule), stock value as in Reports, and orders not fully received. */
export async function inventoryFigures(s: Scope, tracked: boolean, q: DbOrTx = db): Promise<InventoryFigures> {
  const branches = sql.join(s.branchIds.map((id) => sql`${id}::uuid`), sql`, `);
  const lowAtBranch = sql`exists (
    select 1 from unnest(array[${branches}]) as b(id)
    left join stock_level sl on sl.part_id = "part"."id" and sl.branch_id = b.id and sl.garage_id = ${s.garageId}
    where coalesce(sl.on_hand - sl.reserved, 0) <= coalesce("part"."reorder_level", 0))`;
  const [[low], [orders], stock] = await Promise.all([
    q
      .select({ n: count() })
      .from(part)
      .where(and(eq(part.garageId, s.garageId), isNull(part.deletedAt), tracked ? lowAtBranch : eq(part.isAvailable, false))),
    q
      .select({ n: count() })
      .from(purchaseOrder)
      .where(and(eq(purchaseOrder.garageId, s.garageId), inArray(purchaseOrder.branchId, s.branchIds), inArray(purchaseOrder.status, ["pending", "partially_received"]))),
    tracked ? stockReport(s, 1, q) : null,
  ]);
  return { tracked, low: low?.n ?? 0, value: stock ? stock.totals.value : null, orders: orders?.n ?? 0 };
}

// ---------- Customer ratings ----------

export type RatingSummary = { garage: number | null; service: number | null; count: number };

/** Average garage and service rating customers submitted in the range, for visits at the chosen branches. */
export async function ratingSummary(s: Scope, range: Range, q: DbOrTx = db): Promise<RatingSummary> {
  const [r] = await q
    .select({
      garage: sql<string | null>`avg(${jobRating.garageRating})`,
      service: sql<string | null>`avg(${jobRating.serviceRating})`,
      n: count(),
    })
    .from(jobRating)
    .innerJoin(job, eq(job.id, jobRating.jobId))
    .where(and(eq(jobRating.garageId, s.garageId), inArray(job.branchId, s.branchIds), isNotNull(jobRating.submittedAt), inRange(jobRating.submittedAt, range)));
  return {
    garage: r?.garage != null ? Number(r.garage) : null,
    service: r?.service != null ? Number(r.service) : null,
    count: r?.n ?? 0,
  };
}

// ---------- 6-month revenue ----------

export type MonthPoint = { month: string; invoiced: number; collected: number };

/** Issued invoice totals and money received per IST month, for the six months ending today's. */
export async function revenueSeries(s: Scope, today: string, q: DbOrTx = db): Promise<MonthPoint[]> {
  const months = lastMonths(today, 6);
  const since = istStart(`${months[0]}-01`);
  const [invoiced, collected] = await Promise.all([
    q
      .select({ month: istMonth(invoice.issuedAt), value: sql<string>`sum(${invoice.total})` })
      .from(invoice)
      .where(and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.status, "issued"), sql`${invoice.issuedAt} >= ${since}`))
      .groupBy(sql`1`),
    q
      .select({ month: istMonth(payment.receivedAt), value: sql<string>`sum(${payment.amount})` })
      .from(payment)
      .where(and(eq(payment.garageId, s.garageId), inArray(payment.branchId, s.branchIds), eq(payment.status, "received"), sql`${payment.receivedAt} >= ${since}`))
      .groupBy(sql`1`),
  ]);
  const inv = new Map(invoiced.map((r) => [r.month, Number(r.value)]));
  const col = new Map(collected.map((r) => [r.month, Number(r.value)]));
  return months.map((month) => ({ month, invoiced: inv.get(month) ?? 0, collected: col.get(month) ?? 0 }));
}

// ---------- Pending payments queue ----------

export type PendingRow = { id: string; number: string; customerName: string; dueDate: string | null; daysOverdue: number; due: number };

/** The five issued invoices with money due that are furthest past their due date (no due date last). */
export async function pendingQueue(s: Scope, today: string, q: DbOrTx = db): Promise<PendingRow[]> {
  const rows = await q
    .select({
      id: invoice.id,
      number: invoice.number,
      customerName: invoice.customerName,
      dueDate: invoice.dueDate,
      daysOverdue: sql<number>`greatest(${today}::date - coalesce(${invoice.dueDate}, ${today}::date), 0)::int`,
      due: sql<string>`${invoice.total} - ${invoice.amountPaid}`,
    })
    .from(invoice)
    .where(and(eq(invoice.garageId, s.garageId), inArray(invoice.branchId, s.branchIds), eq(invoice.status, "issued"), gt(sql`${invoice.total} - ${invoice.amountPaid}`, 0)))
    .orderBy(sql`${invoice.dueDate} asc nulls last`, desc(sql`${invoice.total} - ${invoice.amountPaid}`), asc(invoice.number))
    .limit(5);
  return rows.map((r) => ({ ...r, number: r.number ?? "", due: Number(r.due) }));
}

// ---------- Recent activity ----------

export type ActivityRow = { id: string; actor: string | null; summary: string; createdAt: Date };

/**
 * The garage's latest activity-log entries (RECENT_ACTIVITY_LIMIT of them). The log has no branch
 * column, so this is garage-wide; the page shows it only to people who can see every branch.
 */
export async function recentActivity(garageId: string, q: DbOrTx = db): Promise<ActivityRow[]> {
  const rows = await q
    .select({ id: activityLog.id, actor: activityLog.actorLabel, summary: activityLog.summary, action: activityLog.action, entityType: activityLog.entityType, createdAt: activityLog.createdAt })
    .from(activityLog)
    .where(eq(activityLog.garageId, garageId))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(RECENT_ACTIVITY_LIMIT);
  return rows.map((r) => ({ id: r.id, actor: r.actor, summary: r.summary ?? `${r.action} ${r.entityType.replace(/_/g, " ")}`, createdAt: r.createdAt }));
}

// ---------- Engineer performance ----------

/**
 * Per engineer (the job card's engineer):
 * - Jobs Completed: sheets whose completion (QC pass, or Work Complete with QC off; work_order.completed_at) falls in the period.
 * - Active: sheets open now.
 * - Avg. Turnaround: over those completed sheets that were started, the mean of
 *   (last "work_completed" timeline event for the sheet before its QC pass, else the QC pass
 *   time) − started_at. Time waiting for QC is therefore not counted when the event exists.
 * - Rework Rate inputs: QC attempts checked in the period and how many failed.
 */
export async function engineerPerformance(s: Scope, range: Range, q: DbOrTx = db): Promise<EngineerRow[]> {
  const workDone = sql`coalesce((select max(${jobEvent.createdAt}) from ${jobEvent} where ${jobEvent.garageId} = ${workOrder.garageId} and ${jobEvent.jobId} = ${workOrder.jobId} and ${jobEvent.type} = 'work_completed' and ${jobEvent.data} ->> 'workOrderId' = ${workOrder.id}::text and ${jobEvent.createdAt} <= ${workOrder.completedAt}), ${workOrder.completedAt})`;
  const scoped = (...more: (SQL | undefined)[]) =>
    and(eq(workOrder.garageId, s.garageId), inArray(job.branchId, s.branchIds), isNotNull(workOrder.engineerStaffId), ...more);

  const [completed, active, qc] = await Promise.all([
    q
      .select({
        staffId: staff.id,
        name: staff.name,
        n: count(),
        minutes: sql<string | null>`avg(extract(epoch from (${workDone} - ${workOrder.startedAt})) / 60) filter (where ${workOrder.startedAt} is not null)`,
      })
      .from(workOrder)
      .innerJoin(job, eq(job.id, workOrder.jobId))
      .innerJoin(staff, and(eq(staff.id, workOrder.engineerStaffId), eq(staff.garageId, s.garageId)))
      .where(scoped(isNotNull(workOrder.completedAt), inRange(workOrder.completedAt, range)))
      .groupBy(staff.id, staff.name),
    q
      .select({ staffId: staff.id, name: staff.name, n: count() })
      .from(workOrder)
      .innerJoin(job, eq(job.id, workOrder.jobId))
      .innerJoin(staff, and(eq(staff.id, workOrder.engineerStaffId), eq(staff.garageId, s.garageId)))
      .where(scoped(inArray(workOrder.status, [...OPEN_SHEET])))
      .groupBy(staff.id, staff.name),
    q
      .select({ staffId: staff.id, name: staff.name, attempts: count(), fails: sql<number>`count(*) filter (where ${qcCheck.result} = 'fail')::int` })
      .from(qcCheck)
      .innerJoin(workOrder, eq(workOrder.id, qcCheck.workOrderId))
      .innerJoin(job, eq(job.id, workOrder.jobId))
      .innerJoin(staff, and(eq(staff.id, workOrder.engineerStaffId), eq(staff.garageId, s.garageId)))
      .where(and(eq(qcCheck.garageId, s.garageId), scoped(isNotNull(qcCheck.result), inRange(qcCheck.checkedAt, range))))
      .groupBy(staff.id, staff.name),
  ]);

  const rows = new Map<string, EngineerRow>();
  const row = (staffId: string, name: string) => {
    let r = rows.get(staffId);
    if (!r) rows.set(staffId, (r = { staffId, name, completed: 0, active: 0, turnaroundMinutes: null, qcAttempts: 0, qcFails: 0 }));
    return r;
  };
  for (const c of completed) Object.assign(row(c.staffId, c.name), { completed: c.n, turnaroundMinutes: c.minutes == null ? null : Math.round(Number(c.minutes)) });
  for (const a of active) row(a.staffId, a.name).active = a.n;
  for (const x of qc) Object.assign(row(x.staffId, x.name), { qcAttempts: x.attempts, qcFails: x.fails });
  return [...rows.values()];
}
