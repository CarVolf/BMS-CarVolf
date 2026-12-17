import "server-only";
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, max, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../server/db";
import { activityLog, customer, garage, job, vehicle, vehicleOwnership } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { registrationKey } from "../../lib/numbering";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { DUE_SOON_DAYS } from "./reminders";
import { isQrToken } from "./qr-token";
import { displayStatus, type OwnerOption, type VehicleDisplayStatus } from "./schemas";
import { RECENT_ACTIVITY_LIMIT } from "../../lib/activity";

export const VEHICLE_SORT = ["registration", "year", "service", "created"] as const;
export const OPEN_STAGES = ["checked_in", "inspection", "estimate", "in_service", "quality_check", "ready_for_delivery"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string | undefined | null): v is string => !!v && UUID.test(v);

export type VehicleRow = {
  id: string;
  registrationNo: string;
  make: string;
  model: string;
  variant: string | null;
  year: number | null;
  fuel: string | null;
  /** The fuel's name from the Vehicle Master (fuel_master). */
  fuelName: string | null;
  ownerId: string;
  ownerName: string;
  ownerPhone: string;
  lastService: string | null;
  status: VehicleDisplayStatus;
};

export type VehicleListFilters = { fuel?: string; status?: string };

function openJobsSubquery(garageId: string) {
  return db
    .select({ vehicleId: job.vehicleId, n: count().as("open_n") })
    .from(job)
    .where(and(eq(job.garageId, garageId), inArray(job.stage, [...OPEN_STAGES])))
    .groupBy(job.vehicleId)
    .as("oj");
}

export async function listVehicles(params: ListParams, filters: VehicleListFilters = {}, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("vehicles"));
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const key = q ? registrationKey(q) : "";
  const digits = q ? q.replace(/\D/g, "") : "";
  const search = q
    ? or(
        key ? ilike(vehicle.registrationKey, `%${key}%`) : undefined,
        ilike(vehicle.make, `%${q}%`),
        ilike(vehicle.model, `%${q}%`),
        ilike(sql`${vehicle.make} || ' ' || ${vehicle.model}`, `%${q}%`),
        ilike(customer.name, `%${q}%`),
        digits.length >= 4 ? ilike(customer.phone, `%${digits}%`) : undefined,
      )
    : undefined;

  const openSq = openJobsSubquery(g);
  const lastSq = db
    .select({ vehicleId: job.vehicleId, last: max(job.checkedInAt).as("last") })
    .from(job)
    .where(and(eq(job.garageId, g), ne(job.stage, "cancelled")))
    .groupBy(job.vehicleId)
    .as("lj");

  const fuelFilter = filters.fuel && /^[a-z0-9_]{1,40}$/.test(filters.fuel) ? eq(vehicle.fuel, filters.fuel) : undefined;
  const statusFilter =
    filters.status === "in_workshop"
      ? gt(sql`coalesce(${openSq.n}, 0)`, 0)
      : filters.status === "active"
        ? and(eq(vehicle.status, "active"), sql`coalesce(${openSq.n}, 0) = 0`)
        : filters.status === "inactive"
          ? and(eq(vehicle.status, "inactive"), sql`coalesce(${openSq.n}, 0) = 0`)
          : undefined;
  const where = liveInGarage(vehicle, g, search as SQL | undefined, fuelFilter, statusFilter as SQL | undefined);

  const sortCol =
    { registration: vehicle.registrationKey, year: vehicle.year, service: lastSq.last, created: vehicle.createdAt }[params.sort?.field ?? "created"] ??
    vehicle.createdAt;
  const order = params.sort ? (params.sort.dir === "desc" ? sql`${sortCol} desc nulls last` : sql`${sortCol} asc nulls last`) : desc(vehicle.createdAt);

  // Open jobs and last service are correlated subqueries (job_vehicle_idx), so they run only for the
  // rows on the page. The status filter and the "service" sort need them for every vehicle, so those
  // keep the garage-wide aggregates.
  const needOpen = statusFilter !== undefined;
  const sortByService = params.sort?.field === "service";
  const openJobsOf = needOpen
    ? sql<number>`coalesce(${openSq.n}, 0)::int`
    : sql<number>`(select count(*) from ${job} where ${job.garageId} = ${g} and ${job.vehicleId} = "vehicle"."id" and ${inArray(job.stage, [...OPEN_STAGES])})::int`;
  const lastServiceOf = sortByService
    ? lastSq.last
    : sql<Date | string | null>`(select max(${job.checkedInAt}) from ${job} where ${job.garageId} = ${g} and ${job.vehicleId} = "vehicle"."id" and ${job.stage} <> 'cancelled')`;

  let page = db
    .select({
      id: vehicle.id,
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      variant: vehicle.variant,
      year: vehicle.year,
      fuel: vehicle.fuel,
      // Outer column fully qualified (see CLAUDE.md: correlated subqueries).
      fuelName: sql<string | null>`(select f.name from fuel_master f where f.code = "vehicle"."fuel")`,
      vehicleStatus: vehicle.status,
      ownerId: customer.id,
      ownerName: customer.name,
      ownerPhone: customer.phone,
      lastService: lastServiceOf,
      openJobs: openJobsOf,
    })
    .from(vehicle)
    .innerJoin(customer, eq(vehicle.customerId, customer.id))
    .$dynamic();
  if (needOpen) page = page.leftJoin(openSq, eq(openSq.vehicleId, vehicle.id));
  if (sortByService) page = page.leftJoin(lastSq, eq(lastSq.vehicleId, vehicle.id));

  // vehicle.customer_id is a NOT NULL foreign key: the customer join only matters to the search.
  let counted = db.select({ total: count() }).from(vehicle).$dynamic();
  if (search) counted = counted.innerJoin(customer, eq(vehicle.customerId, customer.id));
  if (needOpen) counted = counted.leftJoin(openSq, eq(openSq.vehicleId, vehicle.id));

  const [rows, [{ total }]] = await Promise.all([page.where(where).orderBy(order, asc(vehicle.id)).limit(params.size).offset(offsetOf(params)), counted.where(where)]);

  return {
    rows: rows.map(
      ({ vehicleStatus, openJobs, lastService, ...r }): VehicleRow => ({
        ...r,
        lastService: lastService ? new Date(lastService).toISOString() : null,
        status: displayStatus(vehicleStatus, openJobs),
      }),
    ),
    total,
  };
}

export async function vehicleStats() {
  const ctx = await requireModule("vehicles");
  const g = ctx.garage.id;
  const dueBy = sql`current_date + ${DUE_SOON_DAYS}::int`;
  const [[all], [inWorkshop], [insurance], [puc]] = await Promise.all([
    db.select({ n: count() }).from(vehicle).where(liveInGarage(vehicle, g)),
    db
      .select({ n: sql<number>`count(distinct ${job.vehicleId})::int` })
      .from(job)
      .innerJoin(vehicle, eq(job.vehicleId, vehicle.id))
      .where(and(eq(job.garageId, g), inArray(job.stage, [...OPEN_STAGES]), isNull(vehicle.deletedAt))),
    db
      .select({ n: count() })
      .from(vehicle)
      .where(liveInGarage(vehicle, g, eq(vehicle.status, "active"), sql`${vehicle.insuranceExpiry} <= ${dueBy}`)),
    db
      .select({ n: count() })
      .from(vehicle)
      .where(liveInGarage(vehicle, g, eq(vehicle.status, "active"), sql`${vehicle.pucExpiry} <= ${dueBy}`)),
  ]);
  return { total: all!.n, inWorkshop: inWorkshop!.n, insuranceDue: insurance!.n, pucDue: puc!.n };
}

export async function getVehicle(id: string) {
  const ctx = await requireModule("vehicles");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({
      vehicle,
      owner: { id: customer.id, name: customer.name, code: customer.code, phone: customer.phone },
    })
    .from(vehicle)
    .innerJoin(customer, eq(vehicle.customerId, customer.id))
    .where(liveInGarage(vehicle, g, eq(vehicle.id, id)));
  if (!row) return null;

  const [jobs, activity, owners] = await Promise.all([
    db
      .select({ id: job.id, jobNumber: job.jobNumber, stage: job.stage, checkedInAt: job.checkedInAt, complaint: job.complaint, odometerIn: job.odometerIn })
      .from(job)
      .where(and(eq(job.garageId, g), eq(job.vehicleId, id)))
      .orderBy(desc(job.checkedInAt))
      .limit(50),
    db
      .select({ id: activityLog.id, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "vehicle"), eq(activityLog.entityId, id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(RECENT_ACTIVITY_LIMIT),
    db
      .select({ id: vehicleOwnership.id, customerId: customer.id, name: customer.name, fromAt: vehicleOwnership.fromAt, toAt: vehicleOwnership.toAt })
      .from(vehicleOwnership)
      .innerJoin(customer, eq(vehicleOwnership.customerId, customer.id))
      .where(and(eq(vehicleOwnership.garageId, g), eq(vehicleOwnership.vehicleId, id)))
      .orderBy(desc(vehicleOwnership.fromAt)),
  ]);

  const openJobs = jobs.filter((j) => (OPEN_STAGES as readonly string[]).includes(j.stage)).length;
  const lastService = jobs.find((j) => j.stage !== "cancelled")?.checkedInAt ?? null;
  return { ...row, jobs, activity, owners, openJobs, lastService, status: displayStatus(row.vehicle.status, openJobs) };
}

/** Owner prefill for /vehicles/new?customer=<id>. */
export async function getOwnerOption(id: string | undefined): Promise<OwnerOption | null> {
  const ctx = await requireModule("vehicles");
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ id: customer.id, name: customer.name, code: customer.code, phone: customer.phone })
    .from(customer)
    .where(liveInGarage(customer, ctx.garage.id, eq(customer.id, id)));
  return row ?? null;
}

/** Up to 10 live customers in the garage matching name, mobile or code. */
export async function searchOwnerOptions(garageId: string, q: string): Promise<OwnerOption[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const digits = term.replace(/\D/g, "");
  return db
    .select({ id: customer.id, name: customer.name, code: customer.code, phone: customer.phone })
    .from(customer)
    .where(
      liveInGarage(
        customer,
        garageId,
        or(ilike(customer.name, `%${term}%`), ilike(customer.code, `%${term}%`), digits.length >= 3 ? ilike(customer.phone, `%${digits}%`) : undefined),
      ),
    )
    .orderBy(asc(customer.name))
    .limit(10);
}

/** A live vehicle in the garage with this registration (normalised), if any. */
export async function findVehicleByRegistration(garageId: string, registration: string, excludeId?: string) {
  const key = registrationKey(registration);
  if (!key) return null;
  const [row] = await db
    .select({ id: vehicle.id, registrationNo: vehicle.registrationNo, make: vehicle.make, model: vehicle.model, ownerName: customer.name })
    .from(vehicle)
    .innerJoin(customer, eq(vehicle.customerId, customer.id))
    .where(liveInGarage(vehicle, garageId, eq(vehicle.registrationKey, key), excludeId ? ne(vehicle.id, excludeId) : undefined))
    .limit(1);
  return row ?? null;
}

/**
 * Public sticker page. No session: the random token is the only key. Returns no owner data
 * and no prices, only what the windscreen sticker promises.
 */
export async function getPublicVehicle(token: string) {
  if (!isQrToken(token)) return null;
  const [row] = await db
    .select({
      id: vehicle.id,
      garageId: vehicle.garageId,
      garageName: garage.name,
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      variant: vehicle.variant,
      nextServiceDue: vehicle.nextServiceDue,
    })
    .from(vehicle)
    .innerJoin(garage, eq(vehicle.garageId, garage.id))
    .where(and(eq(vehicle.qrToken, token), isNull(vehicle.deletedAt), isNull(garage.deletedAt)));
  if (!row) return null;
  const visits = await db
    .select({ id: job.id, jobNumber: job.jobNumber, checkedInAt: job.checkedInAt })
    .from(job)
    .where(and(eq(job.garageId, row.garageId), eq(job.vehicleId, row.id), ne(job.stage, "cancelled")))
    .orderBy(desc(job.checkedInAt))
    .limit(5);
  return { ...row, visits };
}
