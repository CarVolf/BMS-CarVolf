import "server-only";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { batchesOf, batchesUsed } from "../inventory/batches/queries";
import { getInventorySettings } from "../settings/settings-store";
import { mainInvoice } from "../delivery/release";
import { stockOption } from "../inventory/parts/stock-helpers";
import { resolveServiceParts } from "../service-parts/resolve";
import { letterhead } from "../../server/documents/letterhead";
import { and, asc, count, desc, eq, ilike, inArray, isNull, max, notInArray, or, sql, type SQL } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { cachedServiceCatalogue, cachedBays } from "../../server/reference-cache";
import {
  bay,
  customer,
  delivery,
  inspection,
  invoice,
  job,
  jobEvent,
  part,
  purchaseOrder,
  purchaseOrderLine,
  staff,
  stockLevel,
  user,
  vehicle,
  workOrder,
  workOrderInspectionPoint,
  workOrderLine,
  workOrderRecommendation,
  workOrderTask,
} from "@bms-carvolf/database/schema";
import { isProductKey } from "@bms-carvolf/config/products";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { getJobSummary, getJobTimeline } from "../jobs/queries";
import { fittingCatalogue } from "./fitment";
import { fitOf, partFitIndex, vehicleFit } from "../inventory/parts/fit-queries";
import { DATE_FILTERS, JOB_SHEET_TABS, WO_STATUSES, type DateFilter, type JobSheetTab, type WoStatus } from "./schemas";

/*
 * Job card reads. Lists and stats cover the active branch (the header switcher); a sheet
 * opens only if its branch is one the person can see. Every query filters by garage.
 */

export const JOB_SHEET_SORT = ["number", "started", "expected", "total"] as const;

const isUuid = (v: string | undefined): v is string => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

const DONE_STATUSES: WoStatus[] = ["completed", "delivered", "rwr", "cancelled"];
const TAB_STATUSES: Record<JobSheetTab, WoStatus[] | null> = {
  in_progress: ["received", "in_progress", "paused"],
  awaiting_parts: ["awaiting_parts"],
  awaiting_qc: ["awaiting_qc"],
  // All = the open job cards this page works on; completed ones move to Ready to Deliver and
  // Completed Jobs, RWR ones to RWR.
  all: ["received", "in_progress", "paused", "awaiting_parts", "awaiting_qc"],
};

const istDayStart = sql`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

export type JobSheetRow = {
  id: string;
  number: string;
  jobNumber: string;
  /** The product line the visit is for (@bms-carvolf/config/products). */
  productKey: string;
  customerName: string;
  customerPhone: string;
  vehicle: string;
  registrationNo: string;
  engineer: string | null;
  bay: string | null;
  startedAt: string | null;
  expectedDeliveryAt: string | null;
  overdue: boolean;
  status: WoStatus;
  estimatedTotal: number;
};

export type JobSheetFilters = { tab: JobSheetTab; status?: string; engineer?: string; date?: string; product?: string };

/** "me" resolves to the person's own staff record. */
function engineerFilter(engineer: string | undefined, staffId: string): SQL | undefined {
  if (!engineer || engineer === "all") return undefined;
  if (engineer === "me") return eq(workOrder.engineerStaffId, staffId);
  if (engineer === "none") return isNull(workOrder.engineerStaffId);
  return isUuid(engineer) ? eq(workOrder.engineerStaffId, engineer) : undefined;
}

function dateFilter(date: string | undefined): SQL | undefined {
  if (!date || !(DATE_FILTERS as readonly string[]).includes(date)) return undefined;
  const d = date as DateFilter;
  if (d === "today") return sql`${workOrder.createdAt} >= ${istDayStart}`;
  if (d === "7d") return sql`${workOrder.createdAt} >= ${istDayStart} - interval '6 days'`;
  return sql`${workOrder.createdAt} >= ${istDayStart} - interval '29 days'`;
}

export async function listJobSheets(params: ListParams, filters: JobSheetFilters, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("job_sheets"));
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const tabStatuses = TAB_STATUSES[filters.tab];
  const status = filters.status && (WO_STATUSES as readonly string[]).includes(filters.status) ? (filters.status as WoStatus) : undefined;
  // Every filter but the tab, so each tab can show how many rows it holds.
  const common = and(
    eq(workOrder.garageId, g),
    eq(job.branchId, ctx.branch.id),
    status ? eq(workOrder.status, status) : undefined,
    engineerFilter(filters.engineer, ctx.staff.id),
    dateFilter(filters.date),
    filters.product && isProductKey(filters.product) ? eq(job.productKey, filters.product) : undefined,
    q
      ? or(
          ilike(workOrder.number, `%${q}%`),
          ilike(job.jobNumber, `%${q}%`),
          ilike(customer.name, `%${q}%`),
          ilike(vehicle.registrationNo, `%${q}%`),
          ilike(vehicle.registrationKey, `%${q.replace(/[^a-z0-9]/gi, "").toUpperCase()}%`),
        )
      : undefined,
  );
  const where = and(common, tabStatuses ? inArray(workOrder.status, tabStatuses) : undefined);
  const sortCol =
    { number: workOrder.number, started: workOrder.startedAt, expected: workOrder.expectedDeliveryAt, total: workOrder.estimatedTotal }[params.sort?.field ?? ""] ?? workOrder.createdAt;
  const order = params.sort ? (params.sort.dir === "desc" ? sql`${sortCol} desc nulls last` : sql`${sortCol} asc nulls last`) : byLastActivity(sql`${workOrder.updatedAt}`);

  const base = db
    .select({
      id: workOrder.id,
      number: workOrder.number,
      jobNumber: job.jobNumber,
      productKey: job.productKey,
      customerName: customer.name,
      customerPhone: customer.phone,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      engineer: staff.name,
      bay: bay.name,
      startedAt: workOrder.startedAt,
      expectedDeliveryAt: workOrder.expectedDeliveryAt,
      overdue: sql<boolean>`(${workOrder.expectedDeliveryAt} < now() and ${workOrder.status} not in ('completed','delivered','rwr','cancelled'))`,
      status: workOrder.status,
      estimatedTotal: workOrder.estimatedTotal,
    })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .leftJoin(staff, eq(staff.id, workOrder.engineerStaffId))
    .leftJoin(bay, eq(bay.id, workOrder.bayId));

  const inTab = (t: JobSheetTab) => sql<number>`count(*) filter (where ${workOrder.status} in (${sql.join(TAB_STATUSES[t]!.map((x) => sql`${x}`), sql`, `)}))::int`;
  const [rows, [{ total }], [counts]] = await Promise.all([
    base.where(where).orderBy(order, desc(workOrder.id)).limit(params.size).offset(offsetOf(params)),
    // job.customer_id / vehicle_id are NOT NULL foreign keys: those joins only matter to the search.
    q
      ? db
          .select({ total: count() })
          .from(workOrder)
          .innerJoin(job, eq(job.id, workOrder.jobId))
          .innerJoin(customer, eq(customer.id, job.customerId))
          .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
          .where(where)
      : db.select({ total: count() }).from(workOrder).innerJoin(job, eq(job.id, workOrder.jobId)).where(where),
    db
      .select({ in_progress: inTab("in_progress"), awaiting_parts: inTab("awaiting_parts"), awaiting_qc: inTab("awaiting_qc"), all: inTab("all") })
      .from(workOrder)
      .innerJoin(job, eq(job.id, workOrder.jobId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(common),
  ]);
  return {
    total,
    tabCounts: { in_progress: counts?.in_progress ?? 0, awaiting_parts: counts?.awaiting_parts ?? 0, awaiting_qc: counts?.awaiting_qc ?? 0, all: counts?.all ?? 0 } satisfies Record<JobSheetTab, number>,
    rows: rows.map(
      (r): JobSheetRow => ({
        id: r.id,
        number: r.number,
        jobNumber: r.jobNumber,
        productKey: r.productKey,
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        vehicle: `${r.make} ${r.model}`,
        registrationNo: r.registrationNo,
        engineer: r.engineer,
        bay: r.bay,
        startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
        expectedDeliveryAt: r.expectedDeliveryAt ? new Date(r.expectedDeliveryAt).toISOString() : null,
        overdue: Boolean(r.overdue),
        status: r.status,
        estimatedTotal: r.estimatedTotal,
      }),
    ),
  };
}

/** Active · Completed today (IST) · Overdue · Awaiting parts, for the active branch. */
export async function jobSheetStats() {
  const ctx = await requireModule("job_sheets");
  const [row] = await db
    .select({
      active: sql<number>`count(*) filter (where ${workOrder.status} in ('received','in_progress','awaiting_parts','paused','awaiting_qc'))::int`,
      completedToday: sql<number>`count(*) filter (where ${workOrder.completedAt} >= ${istDayStart})::int`,
      overdue: sql<number>`count(*) filter (where ${workOrder.expectedDeliveryAt} < now() and ${workOrder.status} not in ('completed','delivered','rwr','cancelled'))::int`,
      awaitingParts: sql<number>`count(*) filter (where ${workOrder.status} = 'awaiting_parts')::int`,
    })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    // Every figure counts open sheets or sheets completed today; skip the closed history.
    .where(
      and(
        eq(workOrder.garageId, ctx.garage.id),
        eq(job.branchId, ctx.branch.id),
        or(inArray(workOrder.status, ["received", "in_progress", "awaiting_parts", "paused", "awaiting_qc"]), sql`${workOrder.completedAt} >= ${istDayStart}`),
      ),
    );
  return { active: row?.active ?? 0, completedToday: row?.completedToday ?? 0, overdue: row?.overdue ?? 0, awaitingParts: row?.awaitingParts ?? 0 };
}

/**
 * The person's own staff record is the engineer on an open sheet at this branch: their list
 * opens on "My Jobs". Decided from the staff link, never from the role.
 */
export async function hasAssignedSheets(scope?: GarageContext): Promise<boolean> {
  const ctx = scope ?? (await requireModule("job_sheets"));
  const [row] = await db
    .select({ id: workOrder.id })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .where(and(eq(workOrder.garageId, ctx.garage.id), eq(job.branchId, ctx.branch.id), eq(workOrder.engineerStaffId, ctx.staff.id), notInArray(workOrder.status, DONE_STATUSES)))
    .limit(1);
  return !!row;
}

export async function engineerOptions() {
  const ctx = await requireModule("job_sheets");
  return db
    .select({ value: staff.id, label: staff.name })
    .from(staff)
    .where(and(eq(staff.garageId, ctx.garage.id), eq(staff.status, "active"), isNull(staff.deletedAt)))
    .orderBy(asc(staff.name));
}

export type JobSheetDetail = NonNullable<Awaited<ReturnType<typeof getJobSheet>>>;

export async function getJobSheet(id: string) {
  const ctx = await requireModule("job_sheets");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [wo] = await db
    .select({
      wo: workOrder,
      branchId: job.branchId,
      engineer: staff.name,
      bayName: bay.name,
      inspectionNumber: inspection.number,
    })
    .from(workOrder)
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .leftJoin(staff, eq(staff.id, workOrder.engineerStaffId))
    .leftJoin(bay, eq(bay.id, workOrder.bayId))
    .leftJoin(inspection, and(eq(inspection.id, workOrder.sourceInspectionId), eq(inspection.garageId, g)))
    .where(and(eq(workOrder.id, id), eq(workOrder.garageId, g)));
  if (!wo || !ctx.branches.some((b) => b.id === wo.branchId)) return null;
  const sheet = wo.wo;

  const [summary, timeline, tasks, lines, pos, recommendations, invoices, points, ready, handover] = await Promise.all([
    getJobSummary(g, sheet.jobId),
    getJobTimeline(g, sheet.jobId),
    db.select().from(workOrderTask).where(eq(workOrderTask.workOrderId, sheet.id)).orderBy(asc(workOrderTask.sortOrder)),
    db
      .select({ line: workOrderLine, partNumber: part.partNumber, keepsBatches: part.trackBatches })
      .from(workOrderLine)
      .leftJoin(part, eq(part.id, workOrderLine.partId))
      .where(eq(workOrderLine.workOrderId, sheet.id))
      .orderBy(asc(workOrderLine.sortOrder)),
    db
      .select({
        id: purchaseOrder.id,
        number: purchaseOrder.number,
        status: purchaseOrder.status,
        partIds: sql<string[]>`coalesce(array_agg(${purchaseOrderLine.partId}::text) filter (where ${purchaseOrderLine.partId} is not null), '{}')`,
      })
      .from(purchaseOrder)
      .leftJoin(purchaseOrderLine, eq(purchaseOrderLine.purchaseOrderId, purchaseOrder.id))
      .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.workOrderId, sheet.id)))
      .groupBy(purchaseOrder.id)
      .orderBy(desc(purchaseOrder.createdAt)),
    db
      .select({ rec: workOrderRecommendation, author: user.name })
      .from(workOrderRecommendation)
      .leftJoin(user, eq(user.id, workOrderRecommendation.createdBy))
      .where(and(eq(workOrderRecommendation.garageId, g), eq(workOrderRecommendation.workOrderId, sheet.id)))
      .orderBy(desc(workOrderRecommendation.createdAt)),
    db
      .select({ id: invoice.id, payer: invoice.payer, number: invoice.number, status: invoice.status, total: invoice.total, paymentStatus: invoice.paymentStatus, payLater: invoice.payLater })
      .from(invoice)
      .where(and(eq(invoice.garageId, g), eq(invoice.jobId, sheet.jobId), inArray(invoice.status, ["draft", "issued"]))),
    inspectionPoints(g, sheet.id),
    // The latest move to Ready for Delivery (a reopen and second QC pass moves it again).
    db
      .select({ at: max(jobEvent.createdAt) })
      .from(jobEvent)
      .where(and(eq(jobEvent.garageId, g), eq(jobEvent.jobId, sheet.jobId), eq(jobEvent.type, "stage_changed"), sql`${jobEvent.data}->>'to' = 'ready_for_delivery'`)),
    db
      .select({ deliveredAt: delivery.deliveredAt })
      .from(delivery)
      .where(and(eq(delivery.garageId, g), eq(delivery.jobId, sheet.jobId))),
  ]);
  if (!summary) return null;
  // What is in each batch is stock: garages that don't count it never see quantities. What was used is history.
  const counted = BATCHES_ENABLED && (await getInventorySettings(g)).trackQuantity;
  const [batches, used] = BATCHES_ENABLED
    ? await Promise.all([
        batchesOf(db, { garageId: g, branchId: wo.branchId }, counted ? [...new Set(lines.flatMap((l) => (l.keepsBatches && l.line.partId ? [l.line.partId] : [])))] : []),
        batchesUsed(db, g, lines.filter((l) => l.keepsBatches && l.line.availability === "issued").map((l) => l.line.id)),
      ])
    : [new Map(), new Map()] as [Awaited<ReturnType<typeof batchesOf>>, Awaited<ReturnType<typeof batchesUsed>>];
  return {
    wo: sheet,
    engineer: wo.engineer,
    bayName: wo.bayName,
    inspection: sheet.sourceInspectionId && wo.inspectionNumber ? { id: sheet.sourceInspectionId, number: wo.inspectionNumber } : null,
    job: summary,
    timeline,
    tasks,
    lines: lines.map((l) => ({
      ...l.line,
      partNumber: l.partNumber,
      /** Null unless the part keeps batches: what the branch has, and what this line used once fitted. */
      batches: BATCHES_ENABLED && l.keepsBatches ? { inStock: batches.get(l.line.partId!) ?? [], used: used.get(l.line.id) ?? [] } : null,
    })),
    purchaseOrders: pos,
    recommendations: recommendations.map((r) => ({ ...r.rec, author: r.author })),
    inspectionPoints: points,
    invoice: mainInvoice(invoices),
    readyAt: ready[0]?.at ? new Date(ready[0].at) : null,
    deliveredAt: handover[0]?.deliveredAt ?? null,
  };
}

/** Inspection points on a job card, oldest first (the order they were checked). */
export async function inspectionPoints(garageId: string, woId: string) {
  return db
    .select({
      id: workOrderInspectionPoint.id,
      title: workOrderInspectionPoint.title,
      result: workOrderInspectionPoint.result,
      note: workOrderInspectionPoint.note,
      photoUrl: workOrderInspectionPoint.photoUrl,
      author: user.name,
      createdAt: workOrderInspectionPoint.createdAt,
    })
    .from(workOrderInspectionPoint)
    .leftJoin(user, eq(user.id, workOrderInspectionPoint.createdBy))
    .where(and(eq(workOrderInspectionPoint.garageId, garageId), eq(workOrderInspectionPoint.workOrderId, woId)))
    .orderBy(asc(workOrderInspectionPoint.createdAt));
}

export type InspectionPointRow = Awaited<ReturnType<typeof inspectionPoints>>[number];

/**
 * Bays at the sheet's branch, engineers, the service catalogue and parts with stock there, each
 * with the cars it fits. Given the job, `car` places its vehicle in the Vehicle Master for the
 * Add Part filter, and each service's parts drop those recorded for other cars.
 */
export async function jobSheetEditOptions(branchId: string, jobId?: string) {
  const ctx = await requireModule("job_sheets");
  const g = ctx.garage.id;
  if (!ctx.branches.some((b) => b.id === branchId)) return { bays: [], engineers: [], services: [], parts: [], car: null };
  const [bays, engineers, services, parts, fits, car, inventory] = await Promise.all([
    cachedBays(g, branchId).then((rows) => rows.filter((b) => b.isActive).map((b) => ({ value: b.id, label: b.name }))),
    engineerOptions(),
    cachedServiceCatalogue(g, branchId).then((rows) =>
      rows
        .filter((s) => s.isActive)
        .map(({ id, name, category, price, priceIncludesTax, taxRate, minutes }) => ({ id, name, category, price, priceIncludesTax, taxRate, minutes }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ),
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
        isUniversal: part.isUniversal,
        isAvailable: part.isAvailable,
        available: sql<string>`coalesce((${stockLevel.onHand} - ${stockLevel.reserved})::text, '0')`,
      })
      .from(part)
      .leftJoin(stockLevel, and(eq(stockLevel.partId, part.id), eq(stockLevel.branchId, branchId), eq(stockLevel.garageId, g)))
      .where(and(eq(part.garageId, g), isNull(part.deletedAt), eq(part.isActive, true)))
      .orderBy(asc(part.name)),
    partFitIndex(g),
    // The job's car, placed in the Vehicle Master (by variant, else by its make and model).
    jobId
      ? db
          .select({ vehicleId: job.vehicleId })
          .from(job)
          .where(and(eq(job.id, jobId), eq(job.garageId, g)))
          .then((rows) => vehicleFit(g, rows[0]?.vehicleId))
      : Promise.resolve(null),
    getInventorySettings(g),
  ]);
  const track = inventory.trackQuantity;
  // The parts each service brings onto the job card (Settings → Service Parts, else suggested).
  const serviceParts = await resolveServiceParts(db, g, branchId, services.map((s) => s.id));
  // Every part goes to the picker, which lists the ones that fit (Show All Parts for the rest); each
  // service's own parts drop those recorded for other cars.
  const fitting = fittingCatalogue(
    {
      parts: parts.map(({ isAvailable, available, ...p }) => ({ ...p, ...stockOption(available, isAvailable, track), ...fitOf(fits, p) })),
      services: services.map((s) => ({ ...s, parts: serviceParts.get(s.id)?.parts ?? [], missingParts: serviceParts.get(s.id)?.missing ?? [] })),
    },
    car,
    true,
  );
  return {
    bays,
    engineers,
    services: fitting.services,
    parts: fitting.parts,
    car,
  };
}

/** Garage and branch letterhead plus the sheet, for the printed job card. */
export async function getJobSheetForPrint(id: string) {
  const data = await getJobSheet(id);
  if (!data) return null;
  const ctx = await requireModule("job_sheets");
  const lh = await letterhead(ctx.garage.id, data.job.branchId);
  return { ...data, letterhead: lh };
}

export { JOB_SHEET_TABS };
