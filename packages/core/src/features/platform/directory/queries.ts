import "server-only";
// tenant-scope-file: the customer directory lists every garage's vehicles and customers for a Super Admin with an open directory grant (assertDirectoryGrant), and logs each view
import { and, asc, count, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { city, customer, garage, job, state, vehicle } from "@bms-carvolf/database/schema";
import { recordSecurityEvent } from "../../../server/auth/security-events";
import { logPlatformActivity } from "../../../server/platform-audit";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { registrationKey } from "../../../lib/numbering";
import { assertDirectoryGrant, type DirectoryGrant } from "./access";
import { DIRECTORY_LINKED_VEHICLES, DIRECTORY_MAX_PAGE_SIZE, maskPhone, type DirectoryFilters, type DirectoryTab } from "./schemas";
import type { PlatformContext } from "../../../server/auth/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Never more than DIRECTORY_MAX_PAGE_SIZE rows a page, whatever the URL asks for. */
function capped(params: ListParams): ListParams {
  return { ...params, size: Math.min(params.size, DIRECTORY_MAX_PAGE_SIZE) };
}

/** Which view, which page and filters, and how many rows came back. Never the search text. */
async function logListView(ctx: PlatformContext, grant: DirectoryGrant, view: DirectoryTab, params: ListParams, filters: DirectoryFilters, rows: number) {
  await recordSecurityEvent(db, {
    event: "directory_viewed",
    userId: ctx.user.id,
    detail: { grantId: grant.id, view, page: params.page, garageId: filters.garageId ?? null, searched: Boolean(params.q), rows },
  });
}

/** Live garages for the Garage filter. */
export async function directoryGarages() {
  await assertDirectoryGrant();
  return db.select({ id: garage.id, name: garage.name, code: garage.code }).from(garage).where(isNull(garage.deletedAt)).orderBy(asc(garage.name));
}

export type DirectoryCustomerRow = {
  id: string;
  code: string;
  name: string;
  companyName: string | null;
  phone: string;
  garage: { id: string; name: string; code: string };
  /** How many vehicles are linked; `linkedVehicles` names the newest few. */
  vehicles: number;
  linkedVehicles: { id: string; registrationNo: string; vehicle: string }[];
  lastVisit: string | null;
  addedAt: string;
};

/** Customers every garage added, newest first, with their linked vehicles. Phone numbers are masked here, on the server. */
export async function listDirectoryCustomers(rawParams: ListParams, filters: DirectoryFilters) {
  const { ctx, grant } = await assertDirectoryGrant();
  const params = capped(rawParams);
  const q = params.q?.trim();
  const digits = q?.replace(/\D/g, "") ?? "";
  const where = and(
    isNull(customer.deletedAt),
    isNull(garage.deletedAt),
    filters.garageId ? eq(customer.garageId, filters.garageId) : undefined,
    q ? or(ilike(customer.name, `%${q}%`), ilike(customer.code, `%${q}%`), ilike(customer.companyName, `%${q}%`), digits.length >= 4 ? ilike(customer.phone, `%${digits}%`) : undefined) : undefined,
  );
  const vehicles = sql<number>`(select count(*)::int from vehicle v where v.customer_id = "customer"."id" and v.garage_id = "customer"."garage_id" and v.deleted_at is null)`;
  const linkedVehicles = sql<DirectoryCustomerRow["linkedVehicles"]>`(select coalesce(json_agg(json_build_object('id', x.id, 'registrationNo', x.registration_no, 'vehicle', concat_ws(' ', x.make, x.model)) order by x.created_at desc, x.id desc), '[]'::json) from (select v.id, v.registration_no, v.make, v.model, v.created_at from vehicle v where v.customer_id = "customer"."id" and v.garage_id = "customer"."garage_id" and v.deleted_at is null order by v.created_at desc, v.id desc limit ${DIRECTORY_LINKED_VEHICLES}) x)`;
  const lastVisit = sql<string | null>`(select max(j.checked_in_at) from job j where j.customer_id = "customer"."id" and j.garage_id = "customer"."garage_id")`;
  const [rows, [{ total } = { total: 0 }]] = await Promise.all([
    db
      .select({
        id: customer.id,
        code: customer.code,
        name: customer.name,
        companyName: customer.companyName,
        phone: customer.phone,
        garageId: garage.id,
        garageName: garage.name,
        garageCode: garage.code,
        vehicles,
        linkedVehicles,
        lastVisit,
        addedAt: customer.createdAt,
      })
      .from(customer)
      .innerJoin(garage, eq(garage.id, customer.garageId))
      .where(where)
      .orderBy(desc(customer.createdAt), desc(customer.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ total: count() }).from(customer).innerJoin(garage, eq(garage.id, customer.garageId)).where(where),
  ]);
  await logListView(ctx, grant, "customers", params, filters, rows.length);
  return {
    rows: rows.map(
      (r): DirectoryCustomerRow => ({
        id: r.id,
        code: r.code,
        name: r.name,
        companyName: r.companyName,
        phone: maskPhone(r.phone),
        garage: { id: r.garageId, name: r.garageName, code: r.garageCode },
        vehicles: r.vehicles,
        linkedVehicles: r.linkedVehicles,
        lastVisit: r.lastVisit ? new Date(r.lastVisit).toISOString() : null,
        addedAt: r.addedAt.toISOString(),
      }),
    ),
    total,
    size: params.size,
  };
}

export type DirectoryVehicleRow = {
  id: string;
  registrationNo: string;
  vehicle: string;
  year: number | null;
  fuel: string | null;
  owner: { id: string; name: string };
  garage: { id: string; name: string; code: string };
  lastVisit: string | null;
  addedAt: string;
};

/** Vehicles every garage added, newest first, with the owner's name (no contact details). */
export async function listDirectoryVehicles(rawParams: ListParams, filters: DirectoryFilters) {
  const { ctx, grant } = await assertDirectoryGrant();
  const params = capped(rawParams);
  const q = params.q?.trim();
  const reg = q ? registrationKey(q) : "";
  const where = and(
    isNull(vehicle.deletedAt),
    isNull(garage.deletedAt),
    filters.garageId ? eq(vehicle.garageId, filters.garageId) : undefined,
    q
      ? or(
          reg.length >= 2 ? ilike(vehicle.registrationKey, `%${reg}%`) : undefined,
          ilike(vehicle.make, `%${q}%`),
          ilike(vehicle.model, `%${q}%`),
          ilike(customer.name, `%${q}%`),
        )
      : undefined,
  );
  const lastVisit = sql<string | null>`(select max(j.checked_in_at) from job j where j.vehicle_id = "vehicle"."id" and j.garage_id = "vehicle"."garage_id")`;
  const [rows, [{ total } = { total: 0 }]] = await Promise.all([
    db
      .select({
        id: vehicle.id,
        registrationNo: vehicle.registrationNo,
        make: vehicle.make,
        model: vehicle.model,
        variant: vehicle.variant,
        year: vehicle.year,
        fuel: vehicle.fuel,
        ownerId: customer.id,
        ownerName: customer.name,
        garageId: garage.id,
        garageName: garage.name,
        garageCode: garage.code,
        lastVisit,
        addedAt: vehicle.createdAt,
      })
      .from(vehicle)
      .innerJoin(garage, eq(garage.id, vehicle.garageId))
      .innerJoin(customer, and(eq(customer.id, vehicle.customerId), eq(customer.garageId, vehicle.garageId)))
      .where(where)
      .orderBy(desc(vehicle.createdAt), desc(vehicle.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db
      .select({ total: count() })
      .from(vehicle)
      .innerJoin(garage, eq(garage.id, vehicle.garageId))
      .innerJoin(customer, and(eq(customer.id, vehicle.customerId), eq(customer.garageId, vehicle.garageId)))
      .where(where),
  ]);
  await logListView(ctx, grant, "vehicles", params, filters, rows.length);
  return {
    rows: rows.map(
      (r): DirectoryVehicleRow => ({
        id: r.id,
        registrationNo: r.registrationNo,
        vehicle: [r.make, r.model, r.variant].filter(Boolean).join(" "),
        year: r.year,
        fuel: r.fuel,
        owner: { id: r.ownerId, name: r.ownerName },
        garage: { id: r.garageId, name: r.garageName, code: r.garageCode },
        lastVisit: r.lastVisit ? new Date(r.lastVisit).toISOString() : null,
        addedAt: r.addedAt.toISOString(),
      }),
    ),
    total,
    size: params.size,
  };
}

/**
 * One customer's profile: full contact details, vehicles and recent visits. The view is logged in
 * security_event and in that garage's own activity log ("CarVolf viewed customer CU-…"), so the
 * garage can see when CarVolf looked at its data.
 */
export async function getDirectoryCustomer(id: string) {
  const { ctx, grant } = await assertDirectoryGrant();
  if (!UUID.test(id)) return null;
  const [c] = await db
    .select({
      id: customer.id,
      code: customer.code,
      name: customer.name,
      companyName: customer.companyName,
      type: customer.type,
      phone: customer.phone,
      whatsapp: customer.whatsapp,
      email: customer.email,
      gstin: customer.gstin,
      addressLine1: customer.addressLine1,
      addressLine2: customer.addressLine2,
      cityName: city.name,
      stateName: state.name,
      pincode: customer.pincode,
      addedAt: customer.createdAt,
      garageId: garage.id,
      garageName: garage.name,
      garageCode: garage.code,
    })
    .from(customer)
    .innerJoin(garage, eq(garage.id, customer.garageId))
    .leftJoin(city, eq(city.id, customer.cityId))
    .leftJoin(state, eq(state.id, customer.stateId))
    .where(and(eq(customer.id, id), isNull(customer.deletedAt), isNull(garage.deletedAt)));
  if (!c) return null;

  const [vehicles, visits] = await Promise.all([
    db
      .select({ id: vehicle.id, registrationNo: vehicle.registrationNo, make: vehicle.make, model: vehicle.model, variant: vehicle.variant, year: vehicle.year, fuel: vehicle.fuel, odometerKm: vehicle.odometerKm })
      .from(vehicle)
      .where(and(eq(vehicle.garageId, c.garageId), eq(vehicle.customerId, c.id), isNull(vehicle.deletedAt)))
      .orderBy(asc(vehicle.registrationNo)),
    db
      .select({ id: job.id, jobNumber: job.jobNumber, stage: job.stage, complaint: job.complaint, checkedInAt: job.checkedInAt, registrationNo: vehicle.registrationNo })
      .from(job)
      .innerJoin(vehicle, and(eq(vehicle.id, job.vehicleId), eq(vehicle.garageId, job.garageId)))
      .where(and(eq(job.garageId, c.garageId), eq(job.customerId, c.id)))
      .orderBy(desc(job.checkedInAt))
      .limit(20),
  ]);

  await db.transaction(async (tx) => {
    await logPlatformActivity(tx, ctx, c.garageId, { action: "view", entityType: "customer", entityId: c.id, summary: `CarVolf viewed customer ${c.code} in the directory` });
    await recordSecurityEvent(tx, { event: "directory_viewed", userId: ctx.user.id, detail: { grantId: grant.id, view: "customer", customerId: c.id, garageId: c.garageId } });
  });

  return { customer: c, vehicles, visits };
}

export type DirectoryCustomer = NonNullable<Awaited<ReturnType<typeof getDirectoryCustomer>>>;
