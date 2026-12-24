import "server-only";
import { getInventorySettings } from "../settings/settings-store";
import { stockOption, type StockOption } from "../inventory/parts/stock-helpers";
import { fitOf, partFitIndex, vehicleFit, type PartFit } from "../inventory/parts/fit-queries";
import type { CarFit } from "../job-sheets/fitment";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { customer, estimate, inspection, inspectionItem, job, part, staff, stockLevel, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { getJobSummary } from "../jobs/queries";
import { estimateLabel } from "../estimates/schemas";
import { registrationKey } from "../../lib/numbering";
import { offsetOf, type ListParams } from "../../lib/list-params";

/*
 * Reads for the Inspections screens. Callers pass the garage (and branch) from a page that
 * has passed requireModule("inspections"); nothing here trusts a client-supplied garage.
 */

export const INSPECTION_SORT = ["number", "created"] as const;
export const INSPECTION_STATUSES = ["draft", "completed"] as const;

/** Start of today in India time, as SQL. */
const todayIST = sql`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;
const monthIST = sql`(date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

export type InspectionListRow = {
  id: string;
  number: string;
  jobId: string;
  jobNumber: string;
  registrationNo: string;
  vehicle: string;
  customer: string;
  inspector: string | null;
  type: (typeof inspection.type.enumValues)[number];
  priority: (typeof inspection.priority.enumValues)[number];
  status: (typeof inspection.status.enumValues)[number];
  issues: number;
  attention: number;
  createdAt: string;
};

export async function listInspections(garageId: string, branchId: string, params: ListParams, filters: { status?: string } = {}) {
  const q = params.q?.trim();
  const search = q
    ? or(
        ilike(inspection.number, `%${q}%`),
        ilike(job.jobNumber, `%${q}%`),
        ilike(customer.name, `%${q}%`),
        registrationKey(q) ? ilike(vehicle.registrationKey, `%${registrationKey(q)}%`) : undefined,
      )
    : undefined;
  const status = INSPECTION_STATUSES.find((s) => s === filters.status);
  const where = and(eq(inspection.garageId, garageId), eq(job.branchId, branchId), status ? eq(inspection.status, status) : undefined, search as SQL | undefined);

  // Flag counts per row, evaluated only for the rows on the page (not aggregated garage-wide).
  const flagged = (result: "issue" | "attention") =>
    sql<number>`(select count(*) from ${inspectionItem} where ${inspectionItem.inspectionId} = "inspection"."id" and ${inspectionItem.result} = ${result})::int`;

  const sortCol = { number: inspection.number, created: inspection.createdAt }[params.sort?.field ?? "created"] ?? inspection.createdAt;
  // Drafts first (work waiting), then newest.
  const order = params.sort ? [params.sort.dir === "desc" ? desc(sortCol) : asc(sortCol)] : [byLastActivity(sql`${inspection.updatedAt}`)];

  const base = () =>
    db
      .select({
        id: inspection.id,
        number: inspection.number,
        jobId: job.id,
        jobNumber: job.jobNumber,
        registrationNo: vehicle.registrationNo,
        make: vehicle.make,
        model: vehicle.model,
        customer: customer.name,
        inspector: staff.name,
        type: inspection.type,
        priority: inspection.priority,
        status: inspection.status,
        issues: flagged("issue"),
        attention: flagged("attention"),
        createdAt: inspection.createdAt,
      })
      .from(inspection)
      .innerJoin(job, eq(job.id, inspection.jobId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .leftJoin(staff, eq(staff.id, inspection.inspectorStaffId));

  const [rows, [{ total }]] = await Promise.all([
    base()
      .where(where)
      .orderBy(...order, asc(inspection.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    // Customer and vehicle are NOT NULL foreign keys on job: join them for the total only when searching.
    search
      ? db
          .select({ total: count() })
          .from(inspection)
          .innerJoin(job, eq(job.id, inspection.jobId))
          .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
          .innerJoin(customer, eq(customer.id, job.customerId))
          .where(where)
      : db.select({ total: count() }).from(inspection).innerJoin(job, eq(job.id, inspection.jobId)).where(where),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      jobId: r.jobId,
      jobNumber: r.jobNumber,
      registrationNo: r.registrationNo,
      vehicle: `${r.make} ${r.model}`,
      customer: r.customer,
      inspector: r.inspector,
      type: r.type,
      priority: r.priority,
      status: r.status,
      issues: Number(r.issues),
      attention: Number(r.attention),
      createdAt: new Date(r.createdAt).toISOString(),
    })) satisfies InspectionListRow[],
    total,
  };
}

/** Pending · Completed Today · Issues Flagged (on pending and today's completed inspections). */
export async function inspectionStats(garageId: string, branchId: string) {
  const inBranch = and(eq(inspection.garageId, garageId), eq(job.branchId, branchId));
  const [[pending], [completed], [issues]] = await Promise.all([
    db
      .select({ n: count() })
      .from(inspection)
      .innerJoin(job, eq(job.id, inspection.jobId))
      .where(and(inBranch, eq(inspection.status, "draft"))),
    db
      .select({ month: count(), today: sql<number>`count(*) filter (where ${inspection.completedAt} >= ${todayIST})::int` })
      .from(inspection)
      .innerJoin(job, eq(job.id, inspection.jobId))
      .where(and(inBranch, eq(inspection.status, "completed"), sql`${inspection.completedAt} >= ${monthIST}`)),
    db
      .select({ n: count() })
      .from(inspectionItem)
      .innerJoin(inspection, eq(inspection.id, inspectionItem.inspectionId))
      .innerJoin(job, eq(job.id, inspection.jobId))
      .where(
        and(
          inBranch,
          eq(inspectionItem.result, "issue"),
          or(eq(inspection.status, "draft"), sql`${inspection.completedAt} >= ${todayIST}`),
        ),
      ),
  ]);
  return { pending: pending!.n, completedToday: completed!.today, completedThisMonth: completed!.month, issues: issues!.n };
}

export type InspectionPartOption = {
  id: string;
  partNumber: string;
  name: string;
  category: string | null;
  brand: string | null;
  unit: string;
  sellingPrice: number;
  taxRate: number;
  isUniversal: boolean;
} & StockOption & // available is "0" when the garage doesn't count stock; see stockOption
  PartFit;

/**
 * Active catalogue parts with available stock at one branch and the cars each fits, for the Replace
 * part picker, and where the job's car sits in the Vehicle Master, for its parts filter.
 */
export async function partOptions(garageId: string, branchId: string, vehicleId: string): Promise<{ parts: InspectionPartOption[]; car: CarFit | null }> {
  const [rows, fits, car, settings] = await Promise.all([
    db
    .select({
      id: part.id,
      partNumber: part.partNumber,
      name: part.name,
      category: part.category,
      brand: part.brand,
      unit: part.unit,
      sellingPrice: part.sellingPrice,
      taxRate: part.taxRate,
      isAvailable: part.isAvailable,
      isUniversal: part.isUniversal,
      available: sql<string>`coalesce((${stockLevel.onHand} - ${stockLevel.reserved})::text, '0')`,
    })
    .from(part)
    .leftJoin(stockLevel, and(eq(stockLevel.partId, part.id), eq(stockLevel.garageId, garageId), eq(stockLevel.branchId, branchId)))
    .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), eq(part.isActive, true)))
    .orderBy(asc(part.name)),
    partFitIndex(garageId),
    vehicleFit(garageId, vehicleId),
    getInventorySettings(garageId),
  ]);
  const track = settings.trackQuantity;
  return { parts: rows.map(({ isAvailable, available, ...r }) => ({ ...r, ...stockOption(available, isAvailable, track), ...fitOf(fits, r) })), car };
}

/** Active staff of the garage, for inspector and advisor pickers. */
export async function staffOptions(garageId: string) {
  return db
    .select({ id: staff.id, name: staff.name })
    .from(staff)
    .where(and(eq(staff.garageId, garageId), isNull(staff.deletedAt), eq(staff.status, "active")))
    .orderBy(asc(staff.name));
}

export async function getInspection(garageId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select({ inspection, inspector: staff.name })
    .from(inspection)
    .leftJoin(staff, eq(staff.id, inspection.inspectorStaffId))
    .where(and(eq(inspection.id, id), eq(inspection.garageId, garageId)));
  if (!row) return null;
  const [items, job, [sheet], [quote]] = await Promise.all([
    db
      .select({
        id: inspectionItem.id,
        section: inspectionItem.section,
        component: inspectionItem.component,
        result: inspectionItem.result,
        condition: inspectionItem.condition,
        action: inspectionItem.action,
        partId: inspectionItem.partId,
        partName: part.name,
        partNumber: part.partNumber,
        remarks: inspectionItem.remarks,
      })
      .from(inspectionItem)
      .leftJoin(part, eq(part.id, inspectionItem.partId))
      .where(eq(inspectionItem.inspectionId, id))
      .orderBy(asc(inspectionItem.sortOrder)),
    getJobSummary(garageId, row.inspection.jobId),
    db
      .select({ id: workOrder.id, number: workOrder.number })
      .from(workOrder)
      .where(and(eq(workOrder.garageId, garageId), eq(workOrder.jobId, row.inspection.jobId), inArray(workOrder.status, ["received", "in_progress", "awaiting_parts", "paused", "awaiting_qc", "completed", "delivered"])))
      .limit(1),
    db
      .select({ number: estimate.number, version: estimate.version })
      .from(estimate)
      .where(and(eq(estimate.garageId, garageId), eq(estimate.jobId, row.inspection.jobId), eq(estimate.isCurrent, true), inArray(estimate.status, ["draft", "sent"])))
      .limit(1),
  ]);
  if (!job) return null;
  return { ...row.inspection, inspector: row.inspector, items, job, workOrder: sheet ?? null, awaitingEstimate: !sheet && quote ? estimateLabel(quote.number, quote.version) : null };
}

