import "server-only";
import { and, asc, count, desc, eq, gte, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { appointment, branch, customer, customerAccount, customerAccountVehicle, customerLink, holiday, job, user, vehicle } from "@bms-carvolf/database/schema";
import { inGarage, liveInGarage } from "@bms-carvolf/database/scope";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { registrationKey } from "../../lib/numbering";
import { isUuid } from "../../lib/validation";
import { db } from "../../server/db";
import type { DbOrTx } from "../../server/db/types";
import { parseBranchDetails } from "../branches/schemas";
import { getVehicleOption } from "../check-in/queries";
import { workLines, type AppointmentTab, type RegistrationTab } from "./schemas";

/*
 * Reads for Appointments and Registrations. Callers pass the garage and branch from a page that has
 * passed requireModule("appointments"); nothing here trusts a client-supplied garage.
 */

const todayIST = sql`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;
const day = (n: number) => sql`${todayIST} + (${n} * interval '1 day')`;

const TAB_STATUSES = {
  upcoming: ["confirmed"],
  requests: ["requested"],
  past: ["checked_in", "declined", "cancelled", "no_show"],
} as const satisfies Record<AppointmentTab, readonly (typeof appointment.status.enumValues)[number][]>;

export type AppointmentListRow = {
  id: string;
  status: (typeof appointment.status.enumValues)[number];
  scheduledFor: string;
  name: string;
  phone: string;
  registrationNo: string | null;
  vehicleName: string | null;
  work: string;
  bookedVia: string;
};

export async function listAppointments(garageId: string, branchId: string, tab: AppointmentTab, params: ListParams) {
  const q = params.q?.trim();
  const key = q ? registrationKey(q) : "";
  const digits = q ? q.replace(/\D/g, "") : "";
  const search: SQL | undefined = q
    ? or(
        ilike(appointment.contactName, `%${q}%`),
        key ? ilike(sql`regexp_replace(upper(coalesce(${appointment.registrationNo}, '')), '[^A-Z0-9]', '', 'g')`, `%${key}%`) : undefined,
        digits.length >= 3 ? ilike(appointment.contactPhone, `%${digits}%`) : undefined,
      )
    : undefined;
  const where = and(eq(appointment.garageId, garageId), eq(appointment.branchId, branchId), inArray(appointment.status, [...TAB_STATUSES[tab]]), search);
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(appointment)
      .where(where)
      .orderBy(tab === "past" ? desc(appointment.scheduledFor) : asc(appointment.scheduledFor), asc(appointment.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(appointment).where(where),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      status: r.status,
      scheduledFor: r.scheduledFor.toISOString(),
      name: r.contactName,
      phone: r.contactPhone,
      registrationNo: r.registrationNo,
      vehicleName: r.vehicleName,
      work: workLines(r).join(", "),
      bookedVia: r.bookedVia,
    })) satisfies AppointmentListRow[],
    total: total!.n,
  };
}

/** For the active branch. No-shows cover the last 30 days. */
export async function appointmentStats(garageId: string, branchId: string) {
  const [r] = await db
    .select({
      requests: sql<number>`(count(*) filter (where ${appointment.status} = 'requested'))::int`,
      today: sql<number>`(count(*) filter (where ${appointment.status} = 'confirmed' and ${appointment.scheduledFor} >= ${day(0)} and ${appointment.scheduledFor} < ${day(1)}))::int`,
      week: sql<number>`(count(*) filter (where ${appointment.status} = 'confirmed' and ${appointment.scheduledFor} >= ${day(0)} and ${appointment.scheduledFor} < ${day(7)}))::int`,
      noShows: sql<number>`(count(*) filter (where ${appointment.status} = 'no_show' and ${appointment.scheduledFor} >= ${day(-30)}))::int`,
    })
    .from(appointment)
    .where(and(eq(appointment.garageId, garageId), eq(appointment.branchId, branchId)));
  return r!;
}

/** The branch's hours and the garage's coming holidays, to warn about a closed day. */
export async function bookingCalendar(garageId: string, branchId: string, conn: DbOrTx = db) {
  const [[b], holidays] = await Promise.all([
    conn.select({ details: branch.details }).from(branch).where(and(eq(branch.id, branchId), eq(branch.garageId, garageId))),
    conn.select({ day: holiday.day, name: holiday.name }).from(holiday).where(inGarage(holiday, garageId, gte(holiday.day, sql`(now() at time zone 'Asia/Kolkata')::date`))),
  ]);
  return { hours: parseBranchDetails(b?.details).hours, holidays };
}
export type BookingCalendar = Awaited<ReturnType<typeof bookingCalendar>>;

/** The selected appointment. Its branch must be one the person can see. */
export async function getAppointment(garageId: string, branchIds: string[], id: string | undefined) {
  if (!isUuid(id) || !branchIds.length) return null;
  const [row] = await db
    .select({ a: appointment, jobNumber: job.jobNumber, bookedBy: user.name })
    .from(appointment)
    .leftJoin(job, and(eq(job.id, appointment.jobId), eq(job.garageId, garageId)))
    .leftJoin(user, eq(user.id, appointment.createdBy))
    .where(and(eq(appointment.id, id), eq(appointment.garageId, garageId), inArray(appointment.branchId, branchIds)));
  if (!row) return null;
  return { ...row.a, jobNumber: row.jobNumber, bookedBy: row.bookedBy, vehicleOnFile: await vehicleFor(garageId, row.a) };
}
export type AppointmentDetail = NonNullable<Awaited<ReturnType<typeof getAppointment>>>;

/** The garage's own record of the booked vehicle: the linked one, else the same registration. */
async function vehicleFor(garageId: string, a: { vehicleId: string | null; registrationNo: string | null }) {
  if (a.vehicleId) return getVehicleOption(garageId, a.vehicleId);
  const key = a.registrationNo ? registrationKey(a.registrationNo) : "";
  if (!key) return null;
  const [v] = await db.select({ id: vehicle.id }).from(vehicle).where(liveInGarage(vehicle, garageId, eq(vehicle.registrationKey, key)));
  return v ? getVehicleOption(garageId, v.id) : null;
}

/** Fills Check-In or Create Job Card for a confirmed appointment at this branch (?appointment=<id>). */
export async function getArrival(garageId: string, branchId: string, id: string | undefined) {
  if (!isUuid(id)) return null;
  const [a] = await db
    .select()
    .from(appointment)
    .where(and(eq(appointment.id, id), eq(appointment.garageId, garageId), eq(appointment.branchId, branchId), eq(appointment.status, "confirmed")));
  if (!a) return null;
  return {
    id: a.id,
    name: a.contactName,
    phone: a.contactPhone,
    registrationNo: a.registrationNo,
    vehicleName: a.vehicleName,
    scheduledFor: a.scheduledFor.toISOString(),
    work: workLines(a).join("\n"),
    vehicle: await vehicleFor(garageId, a),
  };
}
export type Arrival = NonNullable<Awaited<ReturnType<typeof getArrival>>>;

// ---------- Registrations ----------

const LINK_STATUS = { new: "requested", accepted: "linked" } as const satisfies Record<RegistrationTab, string>;

export async function listRegistrations(garageId: string, tab: RegistrationTab, params: ListParams) {
  const q = params.q?.trim();
  const digits = q ? q.replace(/\D/g, "") : "";
  const where = and(
    eq(customerLink.garageId, garageId),
    eq(customerLink.status, LINK_STATUS[tab]),
    q ? or(ilike(customerAccount.name, `%${q}%`), digits.length >= 3 ? ilike(customerAccount.phoneNumber, `%${digits}%`) : undefined) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: customerLink.id,
        status: customerLink.status,
        name: customerAccount.name,
        phone: customerAccount.phoneNumber,
        registrationNo: customerAccountVehicle.registrationNo,
        make: customerAccountVehicle.make,
        model: customerAccountVehicle.model,
        createdAt: customerLink.createdAt,
        customerId: customer.id,
        customerName: customer.name,
        customerCode: customer.code,
      })
      .from(customerLink)
      .innerJoin(customerAccount, eq(customerAccount.id, customerLink.customerAccountId))
      .leftJoin(customerAccountVehicle, eq(customerAccountVehicle.id, customerLink.accountVehicleId))
      .leftJoin(customer, and(eq(customer.id, customerLink.customerId), eq(customer.garageId, garageId)))
      .where(where)
      .orderBy(desc(customerLink.createdAt), asc(customerLink.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(customerLink).innerJoin(customerAccount, eq(customerAccount.id, customerLink.customerAccountId)).where(where),
  ]);
  return { rows: rows.map((r) => ({ ...r, phone: r.phone ?? "", createdAt: r.createdAt.toISOString() })), total: total!.n };
}
export type RegistrationRow = Awaited<ReturnType<typeof listRegistrations>>["rows"][number];

export async function newRegistrationCount(garageId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(customerLink).where(and(eq(customerLink.garageId, garageId), eq(customerLink.status, "requested")));
  return r!.n;
}

/**
 * The selected registration, with the garage's customers who have the same email or mobile number: a hint for
 * staff, never a link. The email is proven and the number isn't. The email itself stays here: customers don't
 * share it with garages, so staff learn only that it matches a record they already have.
 */
export async function getRegistration(garageId: string, id: string | undefined) {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ link: customerLink, name: customerAccount.name, phone: customerAccount.phoneNumber, email: customerAccount.email, car: customerAccountVehicle, customerName: customer.name, customerCode: customer.code })
    .from(customerLink)
    .innerJoin(customerAccount, eq(customerAccount.id, customerLink.customerAccountId))
    .leftJoin(customerAccountVehicle, eq(customerAccountVehicle.id, customerLink.accountVehicleId))
    .leftJoin(customer, and(eq(customer.id, customerLink.customerId), eq(customer.garageId, garageId)))
    .where(and(eq(customerLink.id, id), eq(customerLink.garageId, garageId), inArray(customerLink.status, ["requested", "linked"])));
  if (!row) return null;
  const waiting = row.link.status === "requested";
  const [matches, onFile] = await Promise.all([
    waiting
      ? db
          .select({ id: customer.id, name: customer.name, code: customer.code, phone: customer.phone, sameEmail: sql<boolean>`coalesce(lower(${customer.email}) = ${row.email}, false)` })
          .from(customer)
          .where(liveInGarage(customer, garageId, or(sql`lower(${customer.email}) = ${row.email}`, row.phone ? eq(customer.phone, row.phone) : undefined)))
          .orderBy(desc(sql`coalesce(lower(${customer.email}) = ${row.email}, false)`), asc(customer.createdAt))
          .limit(5)
      : Promise.resolve([]),
    row.car ? vehicleFor(garageId, { vehicleId: null, registrationNo: row.car.registrationNo }) : Promise.resolve(null),
  ]);
  return {
    id: row.link.id,
    status: row.link.status,
    createdAt: row.link.createdAt,
    decidedAt: row.link.decidedAt,
    name: row.name,
    phone: row.phone ?? "",
    car: row.car ? { registrationNo: row.car.registrationNo, make: row.car.make, model: row.car.model } : null,
    vehicleOnFile: onFile,
    matches,
    customer: row.link.customerId && row.customerName ? { id: row.link.customerId, name: row.customerName, code: row.customerCode! } : null,
  };
}
export type RegistrationDetail = NonNullable<Awaited<ReturnType<typeof getRegistration>>>;
