import "server-only";
import { priceForSize, type CarSize } from "../services/car-size";
import { carSizeOf } from "../services/car-size-queries";
import { getInventorySettings } from "../settings/settings-store";
import { stockOption } from "../inventory/parts/stock-helpers";
import { resolveServiceParts } from "../service-parts/resolve";
import { fitOf, partFitIndex, vehicleFit } from "../inventory/parts/fit-queries";
import { fitmentFor, type CarFit } from "../job-sheets/fitment";
import { letterhead } from "../../server/documents/letterhead";
import { and, asc, count, desc, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { cachedServiceCatalogue } from "../../server/reference-cache";
import { activityLog, branch, customer, estimate, estimateLine, garage, job, part, staff, stockLevel, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { CLOSED_STAGES } from "../jobs/service";
import { getJobSummary } from "../jobs/queries";

import { displayStatus, type EstimateDisplayStatus, type EstimateStatus, type EstimateView } from "./schemas";

/*
 * Estimate reads. Every query is scoped to the signed-in garage (and lists to the active
 * branch, where the visit happens); pages pass requireModule("estimates") first.
 */

export const ESTIMATE_SORT = ["number", "created", "total", "valid"] as const;

export type EstimateListRow = {
  id: string;
  number: string;
  version: number;
  jobId: string;
  jobNumber: string;
  customerName: string;
  vehicle: string;
  registrationNo: string;
  labour: number;
  parts: number;
  total: number;
  status: EstimateStatus;
  /** Status as shown: "expired" for a sent estimate past its validity. */
  display: EstimateDisplayStatus;
  validUntil: string | null;
};

const notExpired = sql`(${estimate.validUntil} is null or ${estimate.validUntil} >= now())`;
const expired = sql`(${estimate.validUntil} is not null and ${estimate.validUntil} < now())`;

/** Not decided yet, on a visit that is still open. The Open stat and the Open list share this. */
const undecided = and(inArray(estimate.status, ["draft", "sent"]), notInArray(job.stage, CLOSED_STAGES));

function viewFilter(s: EstimateView): SQL | undefined {
  if (s === "all") return undefined;
  if (s === "open") return undecided;
  if (s === "sent") return and(eq(estimate.status, "sent"), notExpired);
  if (s === "expired") return and(eq(estimate.status, "sent"), expired);
  return eq(estimate.status, s);
}

/**
 * Rows for the list total. job.customer_id and job.vehicle_id are NOT NULL foreign keys, so the
 * customer and vehicle joins never drop a row: they're only needed when the search reads them.
 */
function countRows(where: SQL | undefined, searching: boolean) {
  const base = db.select({ total: count() }).from(estimate).innerJoin(job, eq(job.id, estimate.jobId));
  return searching
    ? base.innerJoin(customer, eq(customer.id, job.customerId)).innerJoin(vehicle, eq(vehicle.id, job.vehicleId)).where(where)
    : base.where(where);
}

/** Current versions only, for the active branch. Every status unless a view is given. */
export async function listEstimates(params: ListParams, filters: { status?: EstimateView } = {}, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("estimates"));
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const search = q
    ? or(
        ilike(estimate.number, `%${q}%`),
        ilike(job.jobNumber, `%${q}%`),
        ilike(customer.name, `%${q}%`),
        ilike(customer.phone, `%${q.replace(/\s/g, "")}%`),
        ilike(vehicle.registrationNo, `%${q}%`),
      )
    : undefined;
  const where = and(eq(estimate.garageId, g), eq(estimate.isCurrent, true), eq(job.branchId, ctx.branch.id), search, viewFilter(filters.status ?? "all"));

  // Labour/parts split per row, evaluated only for the rows on the page (not aggregated garage-wide).
  const lineSum = (kinds: SQL) =>
    sql<string>`(select coalesce(sum(${estimateLine.taxableAmount} + ${estimateLine.discount}), 0) from ${estimateLine} where ${estimateLine.estimateId} = "estimate"."id" and ${kinds})`;

  const sortCol =
    { number: estimate.number, created: estimate.createdAt, total: estimate.total, valid: estimate.validUntil }[params.sort?.field ?? "created"] ?? estimate.createdAt;
  const order = params.sort ? (params.sort.dir === "desc" ? desc(sortCol) : asc(sortCol)) : byLastActivity(sql`${estimate.updatedAt}`);

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: estimate.id,
        number: estimate.number,
        version: estimate.version,
        jobId: job.id,
        jobNumber: job.jobNumber,
        customerName: customer.name,
        make: vehicle.make,
        model: vehicle.model,
        registrationNo: vehicle.registrationNo,
        labour: lineSum(sql`${estimateLine.kind} in ('service', 'labour')`),
        parts: lineSum(sql`${estimateLine.kind} = 'part'`),
        total: estimate.total,
        status: estimate.status,
        validUntil: estimate.validUntil,
      })
      .from(estimate)
      .innerJoin(job, eq(job.id, estimate.jobId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(where)
      .orderBy(order, desc(estimate.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    countRows(where, !!search),
  ]);
  const now = new Date();
  return {
    rows: rows.map(
      (r): EstimateListRow => ({
        id: r.id,
        number: r.number,
        version: r.version,
        jobId: r.jobId,
        jobNumber: r.jobNumber,
        customerName: r.customerName,
        vehicle: `${r.make} ${r.model}`,
        registrationNo: r.registrationNo,
        labour: Number(r.labour ?? 0),
        parts: Number(r.parts ?? 0),
        total: r.total,
        status: r.status,
        display: displayStatus(r, now),
        validUntil: r.validUntil ? new Date(r.validUntil).toISOString() : null,
      }),
    ),
    total,
  };
}

/** Open (draft or sent, on an open job) · Awaiting Approval · Approved in 30 days · Avg. value of estimates sent in 30 days. */
export async function estimateStats() {
  const ctx = await requireModule("estimates");
  const scope = and(eq(estimate.garageId, ctx.garage.id), eq(estimate.isCurrent, true), eq(job.branchId, ctx.branch.id));
  const from = () => db.select({ n: count() }).from(estimate).innerJoin(job, eq(job.id, estimate.jobId));
  const [[open], [awaiting], [approved], [avg]] = await Promise.all([
    from().where(and(scope, undecided)),
    from().where(and(scope, eq(estimate.status, "sent"), notExpired)),
    from().where(and(scope, eq(estimate.status, "approved"), sql`${estimate.decidedAt} >= now() - interval '30 days'`)),
    db
      .select({ value: sql<string | null>`round(avg(${estimate.total}))::bigint` })
      .from(estimate)
      .innerJoin(job, eq(job.id, estimate.jobId))
      .where(and(scope, sql`${estimate.sentAt} >= now() - interval '30 days'`)),
  ]);
  return { open: open!.n, awaiting: awaiting!.n, approved30: approved!.n, avgValue: avg?.value != null ? Number(avg.value) : null };
}

export type EstimateDetail = NonNullable<Awaited<ReturnType<typeof getEstimate>>>;
export type EstimateLineRow = EstimateDetail["lines"][number];

export async function getEstimate(id: string) {
  const ctx = await requireModule("estimates");
  const g = ctx.garage.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select({ estimate, preparedByName: staff.name })
    .from(estimate)
    .leftJoin(staff, eq(staff.id, estimate.preparedBy))
    .where(and(eq(estimate.id, id), eq(estimate.garageId, g)));
  if (!row) return null;
  const e = row.estimate;

  const [jobSummary, lines, versions, sheet, activity] = await Promise.all([
    getJobSummary(g, e.jobId),
    db
      .select({
        id: estimateLine.id,
        kind: estimateLine.kind,
        garageServiceId: estimateLine.garageServiceId,
        partId: estimateLine.partId,
        partNumber: part.partNumber,
        description: estimateLine.description,
        hsnSac: estimateLine.hsnSac,
        quantity: estimateLine.quantity,
        unit: estimateLine.unit,
        unitPrice: estimateLine.unitPrice,
        discount: estimateLine.discount,
        taxRate: estimateLine.taxRate,
        taxableAmount: estimateLine.taxableAmount,
        taxAmount: estimateLine.taxAmount,
        total: estimateLine.total,
        minutes: estimateLine.minutes,
      })
      .from(estimateLine)
      .leftJoin(part, eq(part.id, estimateLine.partId))
      .where(eq(estimateLine.estimateId, e.id))
      .orderBy(asc(estimateLine.sortOrder), asc(estimateLine.id)),
    db
      .select({ id: estimate.id, version: estimate.version, status: estimate.status, isCurrent: estimate.isCurrent, total: estimate.total, createdAt: estimate.createdAt, validUntil: estimate.validUntil })
      .from(estimate)
      .where(and(eq(estimate.garageId, g), eq(estimate.jobId, e.jobId), eq(estimate.number, e.number)))
      .orderBy(desc(estimate.version)),
    db
      .select({ id: workOrder.id, number: workOrder.number, status: workOrder.status })
      .from(workOrder)
      .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, e.jobId), notInArray(workOrder.status, ["cancelled", "rwr"])))
      .limit(1),
    db
      .select({ id: activityLog.id, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "estimate"), eq(activityLog.entityId, e.id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(50),
  ]);
  if (!jobSummary) return null;
  return { estimate: e, preparedByName: row.preparedByName, job: jobSummary, lines, versions, workOrder: sheet[0] ?? null, activity };
}

/** Letterhead and document settings (estimate terms) for the printed estimate. */
export async function estimatePrintContext(branchId: string) {
  const ctx = await requireModule("estimates");
  return letterhead(ctx.garage.id, branchId);
}

/** GSTIN the estimate is issued under: the branch's, else the garage's. */
export async function issuerGstin(branchId: string) {
  const ctx = await requireModule("estimates");
  return issuerGstinFor(ctx.garage.id, branchId);
}

/** The same for an action that has passed assertCan. */
export async function issuerGstinFor(garageId: string, branchId: string) {
  const [row] = await db
    .select({ branchGstin: branch.gstin, garageGstin: garage.gstin })
    .from(branch)
    .innerJoin(garage, eq(garage.id, branch.garageId))
    .where(and(eq(branch.id, branchId), eq(branch.garageId, garageId)));
  return row?.branchGstin ?? row?.garageGstin ?? null;
}

export type EstimateFormOptions = Awaited<ReturnType<typeof lineCatalogue>> & { car: CarFit | null };

/**
 * Service catalogue (garage-wide and this branch's), active parts with live available stock at the
 * job's branch, and where the job's vehicle sits in the Vehicle Master for the parts filter.
 */
export async function estimateFormOptions(branchId: string, vehicleId?: string | null): Promise<EstimateFormOptions> {
  const ctx = await requireModule("estimates");
  return estimateOptionsFor(ctx.garage.id, branchId, vehicleId);
}

/** The same for an action that has passed assertCan: the garage and branch come from its context. */
export async function estimateOptionsFor(garageId: string, branchId: string, vehicleId?: string | null): Promise<EstimateFormOptions> {
  const { size } = await carSizeOf(garageId, vehicleId);
  const [catalogue, car] = await Promise.all([lineCatalogue(garageId, branchId, size), vehicleFit(garageId, vehicleId)]);
  return { ...catalogue, parts: catalogue.parts.map((p) => ({ ...p, ...fitmentFor(p, car) })), car };
}

/**
 * The same catalogue for any caller that has already passed its own guard (Create Service
 * Order checks job_sheets "create"). Scoped to the given garage and branch.
 */
export async function lineCatalogue(g: string, branchId: string, size: CarSize | null = null) {
  const [services, parts, levels, fits, inventory] = await Promise.all([
    cachedServiceCatalogue(g, branchId),
    db
      .select({ id: part.id, partNumber: part.partNumber, name: part.name, category: part.category, brand: part.brand, unit: part.unit, taxRate: part.taxRate, sellingPrice: part.sellingPrice, isActive: part.isActive, isUniversal: part.isUniversal, isAvailable: part.isAvailable })
      .from(part)
      .where(and(eq(part.garageId, g), isNull(part.deletedAt)))
      .orderBy(asc(part.name)),
    db
      .select({ partId: stockLevel.partId, available: sql<string>`(${stockLevel.onHand} - ${stockLevel.reserved})::text` })
      .from(stockLevel)
      .where(and(eq(stockLevel.garageId, g), eq(stockLevel.branchId, branchId))),
    // The cars each part fits, for the pickers' filter and detail line.
    partFitIndex(g),
    getInventorySettings(g),
  ]);
  const track = inventory.trackQuantity;
  const available = new Map(levels.map((l) => [l.partId, l.available]));
  // The parts each service brings onto a job card (garage's own, else a suggested in-stock one).
  const serviceParts = await resolveServiceParts(db, g, branchId, services.filter((s) => s.isActive).map((s) => s.id));
  return {
    // Priced for the vehicle's size where the service has a price for it.
    services: services.map((row) => ({ ...row, price: priceForSize(row.price, row.sizePrices, size) })).map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      minutes: s.minutes,
      taxRate: s.taxRate,
      isActive: s.isActive,
      // Catalogue prices can include GST; the estimate always works in pre-tax prices.
      unitPrice: s.priceIncludesTax ? Math.round((s.price * 10_000) / (10_000 + s.taxRate)) : s.price,
      parts: serviceParts.get(s.id)?.parts ?? [],
      missingParts: serviceParts.get(s.id)?.missing ?? [],
    })),
    parts: parts.map(({ isAvailable, ...p }) => ({ ...p, ...stockOption(available.get(p.id), isAvailable, track), ...fitOf(fits, p) })),
  };
}

export type PickerJob = {
  id: string;
  jobNumber: string;
  stage: (typeof job.stage.enumValues)[number];
  checkedInAt: Date;
  customerName: string;
  vehicle: string;
  registrationNo: string;
  complaint: string | null;
  estimateId: string | null;
  estimateNumber: string | null;
  estimateVersion: number | null;
};

/** The active branch's open visits, newest first, with their current estimate if any. */
export async function openJobsForEstimate(): Promise<PickerJob[]> {
  const ctx = await requireModule("estimates");
  const g = ctx.garage.id;
  const rows = await db
    .select({
      id: job.id,
      jobNumber: job.jobNumber,
      stage: job.stage,
      checkedInAt: job.checkedInAt,
      customerName: customer.name,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      complaint: job.complaint,
      estimateId: estimate.id,
      estimateNumber: estimate.number,
      estimateVersion: estimate.version,
    })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .leftJoin(estimate, and(eq(estimate.jobId, job.id), eq(estimate.isCurrent, true)))
    .where(and(eq(job.garageId, g), eq(job.branchId, ctx.branch.id), notInArray(job.stage, CLOSED_STAGES)))
    .orderBy(desc(job.checkedInAt))
    .limit(200);
  return rows.map(({ make, model, ...r }) => ({ ...r, vehicle: `${make} ${model}` }));
}

/** The job's current estimate id, if it has one. */
export async function currentEstimateForJob(jobId: string) {
  const ctx = await requireModule("estimates");
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const [row] = await db
    .select({ id: estimate.id })
    .from(estimate)
    .where(and(eq(estimate.garageId, ctx.garage.id), eq(estimate.jobId, jobId), eq(estimate.isCurrent, true)))
    .limit(1);
  return row?.id ?? null;
}
