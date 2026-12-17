import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { customer, estimate, inspection, job, rwrCase, vehicle, vehicleVariant } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { CLOSED_STAGES } from "../jobs/service";
import { getJobSummary, getJobTimeline } from "../jobs/queries";
import { registrationKey } from "../../lib/numbering";
import { offsetOf, type ListParams } from "../../lib/list-params";
import type { CheckInTab, CheckInVehicleOption } from "./schemas";

/*
 * Reads for the Check-In screen. Callers pass the garage and branch from a page or action that
 * has passed requireModule/assertCan("check_in"); nothing here trusts a client-supplied garage.
 */

/** The stages Check-In looks after: arrival until the customer's decision. */
const FRONT_STAGES = ["checked_in", "inspection", "estimate", "rwr"] as const;
const todayIST = sql`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

export type CheckInRow = {
  id: string;
  jobNumber: string;
  stage: (typeof job.stage.enumValues)[number];
  source: (typeof job.source.enumValues)[number];
  complaint: string | null;
  checkedInAt: string;
  customer: string;
  registrationNo: string;
  vehicle: string;
};

export async function listCheckIns(garageId: string, branchId: string, params: ListParams, tab: CheckInTab) {
  const q = params.q?.trim();
  const key = q ? registrationKey(q) : "";
  const digits = q ? q.replace(/\D/g, "") : "";
  const search = q
    ? or(
        ilike(job.jobNumber, `%${q}%`),
        ilike(customer.name, `%${q}%`),
        key ? ilike(vehicle.registrationKey, `%${key}%`) : undefined,
        digits.length >= 3 ? ilike(customer.phone, `%${digits}%`) : undefined,
      )
    : undefined;
  const stages = tab === "all" ? [...FRONT_STAGES] : [tab];
  const where = and(eq(job.garageId, garageId), eq(job.branchId, branchId), inArray(job.stage, stages), search as SQL | undefined);

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: job.id,
        jobNumber: job.jobNumber,
        stage: job.stage,
        source: job.source,
        complaint: job.complaint,
        checkedInAt: job.checkedInAt,
        customer: customer.name,
        registrationNo: vehicle.registrationNo,
        make: vehicle.make,
        model: vehicle.model,
      })
      .from(job)
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(where)
      .orderBy(byLastActivity(), asc(job.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    // job.customer_id / vehicle_id are NOT NULL foreign keys: those joins only matter to the search.
    search
      ? db.select({ total: count() }).from(job).innerJoin(customer, eq(customer.id, job.customerId)).innerJoin(vehicle, eq(vehicle.id, job.vehicleId)).where(where)
      : db.select({ total: count() }).from(job).where(where),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      jobNumber: r.jobNumber,
      stage: r.stage,
      source: r.source,
      complaint: r.complaint,
      checkedInAt: new Date(r.checkedInAt).toISOString(),
      customer: r.customer,
      registrationNo: r.registrationNo,
      vehicle: `${r.make} ${r.model}`,
    })) satisfies CheckInRow[],
    total,
  };
}

/** Awaiting Decision · Estimates Sent · Checked In Today · RWR (today), for the active branch. */
export async function checkInStats(garageId: string, branchId: string) {
  const inBranch = and(eq(job.garageId, garageId), eq(job.branchId, branchId));
  const [[awaiting], [sent], [today], [rwr]] = await Promise.all([
    db.select({ n: count() }).from(job).where(and(inBranch, eq(job.stage, "checked_in"))),
    db
      .select({ n: count() })
      .from(estimate)
      .innerJoin(job, eq(job.id, estimate.jobId))
      .where(and(inBranch, eq(estimate.isCurrent, true), eq(estimate.status, "sent"), eq(job.stage, "estimate"))),
    db.select({ n: count() }).from(job).where(and(inBranch, sql`${job.checkedInAt} >= ${todayIST}`)),
    db
      .select({ n: count() })
      .from(rwrCase)
      .innerJoin(job, eq(job.id, rwrCase.jobId))
      .where(and(inBranch, sql`${rwrCase.createdAt} >= ${todayIST}`)),
  ]);
  return { awaiting: awaiting!.n, estimatesSent: sent!.n, today: today!.n, rwrToday: rwr!.n };
}

/** Up to 10 live vehicles matching a registration, VIN, owner mobile, owner name or make/model, with any open job. */
export async function searchVehicles(garageId: string, q: string): Promise<CheckInVehicleOption[]> {
  const term = q.trim().slice(0, 100);
  if (term.length < 2) return [];
  const key = registrationKey(term);
  const digits = term.replace(/\D/g, "");
  const rows = await db
    .select({
      id: vehicle.id,
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      modelId: vehicleVariant.modelId,
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      odometerKm: vehicle.odometerKm,
    })
    .from(vehicle)
    .innerJoin(customer, eq(customer.id, vehicle.customerId))
    .leftJoin(vehicleVariant, eq(vehicleVariant.id, vehicle.variantId))
    .where(
      liveInGarage(
        vehicle,
        garageId,
        isNull(customer.deletedAt),
        or(
          key.length >= 2 ? ilike(vehicle.registrationKey, `%${key}%`) : undefined,
          // VIN / chassis number: stored upper case; any run of 5+ characters of it.
          key.length >= 5 ? ilike(vehicle.vin, `%${key}%`) : undefined,
          digits.length >= 4 ? ilike(customer.phone, `%${digits}%`) : undefined,
          ilike(customer.name, `%${term}%`),
          ilike(sql`${vehicle.make} || ' ' || ${vehicle.model}`, `%${term}%`),
        ),
      ),
    )
    .orderBy(asc(vehicle.registrationNo))
    .limit(10);
  return withOpenJobs(garageId, rows);
}

/** One vehicle as a picker option (prefill from /check-in?vehicle=<id>). */
export async function getVehicleOption(garageId: string, id: string | undefined): Promise<CheckInVehicleOption | null> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await db
    .select({
      id: vehicle.id,
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      modelId: vehicleVariant.modelId,
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      odometerKm: vehicle.odometerKm,
    })
    .from(vehicle)
    .innerJoin(customer, eq(customer.id, vehicle.customerId))
    .leftJoin(vehicleVariant, eq(vehicleVariant.id, vehicle.variantId))
    .where(liveInGarage(vehicle, garageId, eq(vehicle.id, id)));
  const [row] = await withOpenJobs(garageId, rows);
  return row ?? null;
}

type VehicleRow = Omit<CheckInVehicleOption, "openJob" | "lastOdometerKm"> & { odometerKm: number | null };

async function withOpenJobs(garageId: string, rows: VehicleRow[]): Promise<CheckInVehicleOption[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  // Highest km recorded at any check-in, for vehicles whose record was never updated.
  const readings = await db
    .select({ vehicleId: job.vehicleId, km: sql<number | null>`max(${job.odometerIn})` })
    .from(job)
    .where(and(eq(job.garageId, garageId), inArray(job.vehicleId, ids)))
    .groupBy(job.vehicleId);
  const lastJobKm = new Map(readings.map((r) => [r.vehicleId, r.km == null ? null : Number(r.km)]));
  const open = await db
    .select({ id: job.id, jobNumber: job.jobNumber, vehicleId: job.vehicleId })
    .from(job)
    .where(and(eq(job.garageId, garageId), inArray(job.vehicleId, ids), notInArray(job.stage, CLOSED_STAGES)))
    .orderBy(desc(job.checkedInAt));
  const byVehicle = new Map<string, { id: string; jobNumber: string }>();
  for (const o of open) if (!byVehicle.has(o.vehicleId)) byVehicle.set(o.vehicleId, { id: o.id, jobNumber: o.jobNumber });
  return rows.map(({ odometerKm, ...r }) => {
    const known = [odometerKm, lastJobKm.get(r.id)].filter((k): k is number => k != null);
    return { ...r, lastOdometerKm: known.length ? Math.max(...known) : null, openJob: byVehicle.get(r.id) ?? null };
  });
}

/** Everything the selected-job panel shows. */
export async function getCheckInPanel(garageId: string, jobId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const summary = await getJobSummary(garageId, jobId);
  if (!summary) return null;
  const [timeline, inspections, [rwr], [reopened]] = await Promise.all([
    getJobTimeline(garageId, jobId, 30),
    db
      .select({ id: inspection.id, number: inspection.number, status: inspection.status })
      .from(inspection)
      .where(and(eq(inspection.garageId, garageId), eq(inspection.jobId, jobId)))
      .orderBy(desc(inspection.createdAt))
      .limit(1),
    db
      .select({ reason: rwrCase.reason, note: rwrCase.reasonNote, stage: rwrCase.stage, at: rwrCase.createdAt })
      .from(rwrCase)
      .where(and(eq(rwrCase.garageId, garageId), eq(rwrCase.jobId, jobId)))
      .orderBy(desc(rwrCase.createdAt))
      .limit(1),
    summary.reopenedFromJobId
      ? db
          .select({ id: job.id, jobNumber: job.jobNumber })
          .from(job)
          .where(and(eq(job.garageId, garageId), eq(job.id, summary.reopenedFromJobId)))
      : Promise.resolve([] as { id: string; jobNumber: string }[]),
  ]);
  return { job: summary, timeline, inspection: inspections[0] ?? null, rwr: rwr ?? null, reopenedFrom: reopened ?? null };
}
