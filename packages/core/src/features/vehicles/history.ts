import "server-only";
import { and, asc, count, desc, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import { db } from "../../server/db";
import { garage, job, vehicle, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { requireModule } from "../../server/auth/session";
import { isUuid } from "./queries";
import { isQrToken } from "./qr-token";

/*
 * Service history of one registration number across every garage on CarVolf
 * (docs/security/rbac-permission-matrix.md → Cross-garage service history).
 *
 * A vehicle row belongs to one garage, so the same car serviced at two garages is two rows with
 * the same registration key. History joins them by that key. What leaves a garage here is the
 * visit and the work done: the garage's name, job number, date, odometer, complaint, services and
 * parts with quantities. Never the owner, the phone number, the billed customer or any amount.
 */

export const HISTORY_LIMIT = 50;

export type HistoryPart = { description: string; quantity: string; unit: string };
export type HistoryVisit = {
  id: string;
  garageId: string;
  garageName: string;
  jobNumber: string;
  stage: string;
  checkedInAt: Date;
  odometerIn: number | null;
  complaint: string | null;
  /** Service and labour lines, in job card order. */
  services: string[];
  parts: HistoryPart[];
};

/** Jobs on this registration in garages that are still on CarVolf; cancelled visits and deleted vehicles are left out. */
const onRegistration = (key: string) =>
  and(eq(vehicle.registrationKey, key), isNull(vehicle.deletedAt), isNull(garage.deletedAt), ne(job.stage, "cancelled"));

/**
 * Newest first. Call only after the caller is entitled to this registration's history. `until`
 * leaves out visits checked in later (a bought history ends on the day it was paid for).
 */
export async function historyByRegistration(key: string, limit = HISTORY_LIMIT, until?: Date): Promise<HistoryVisit[]> {
  const jobs = await db
    .select({
      id: job.id,
      garageId: job.garageId,
      garageName: garage.name,
      jobNumber: job.jobNumber,
      stage: job.stage,
      checkedInAt: job.checkedInAt,
      odometerIn: job.odometerIn,
      complaint: job.complaint,
    })
    .from(job)
    .innerJoin(vehicle, eq(job.vehicleId, vehicle.id))
    .innerJoin(garage, eq(job.garageId, garage.id))
    .where(and(onRegistration(key), until ? lte(job.checkedInAt, until) : undefined))
    .orderBy(desc(job.checkedInAt), desc(job.id))
    .limit(limit);
  if (jobs.length === 0) return [];

  const lines = await db
    .select({
      jobId: workOrder.jobId,
      kind: workOrderLine.kind,
      description: workOrderLine.description,
      quantity: workOrderLine.quantity,
      unit: workOrderLine.unit,
    })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrderLine.workOrderId, workOrder.id))
    .where(and(inArray(workOrder.jobId, jobs.map((j) => j.id)), ne(workOrder.status, "cancelled")))
    .orderBy(asc(workOrder.createdAt), asc(workOrderLine.sortOrder));

  return jobs.map((j) => {
    const own = lines.filter((l) => l.jobId === j.id);
    return {
      ...j,
      services: own.filter((l) => l.kind === "service" || l.kind === "labour").map((l) => l.description),
      parts: own.filter((l) => l.kind === "part").map(({ description, quantity, unit }) => ({ description, quantity, unit })),
    };
  });
}

export async function countVisitsByRegistration(key: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(job)
    .innerJoin(vehicle, eq(job.vehicleId, vehicle.id))
    .innerJoin(garage, eq(job.garageId, garage.id))
    .where(onRegistration(key));
  return row?.n ?? 0;
}

/** Price of the full history for someone who scanned the windscreen QR, in paise, GST included. */
export const FULL_HISTORY_PRICE = 14_900;

/**
 * Public sticker page (/v/[token]). No session: the random token is the only key. Free: the
 * vehicle, its next service and the last visit at any garage. The earlier visits and the parts
 * used are only counted here. They are paid for (FULL_HISTORY_PRICE) and open only on the buyer's own
 * payment page (/pay/[token], features/platform/payments), never here: anyone can scan the sticker.
 */
export async function getPublicVehicle(token: string) {
  if (!isQrToken(token)) return null;
  const [row] = await db
    .select({
      registrationKey: vehicle.registrationKey,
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
  const { registrationKey: key, ...shown } = row;
  const [[last], total] = await Promise.all([historyByRegistration(key, 1), countVisitsByRegistration(key)]);
  // The free view leaves out the parts; the complaint is the owner's own words, so it stays.
  const lastVisit = last ? { garageName: last.garageName, jobNumber: last.jobNumber, checkedInAt: last.checkedInAt, odometerIn: last.odometerIn, complaint: last.complaint, services: last.services } : null;
  return { ...shown, lastVisit, earlierVisits: Math.max(0, total - 1) };
}

/** The registration behind a sticker, for buying its full history. Null when there is nothing to sell. */
export async function historyForSale(token: string): Promise<{ registrationKey: string; registrationNo: string } | null> {
  if (typeof token !== "string" || !isQrToken(token)) return null;
  const [row] = await db
    .select({ registrationKey: vehicle.registrationKey, registrationNo: vehicle.registrationNo })
    .from(vehicle)
    .innerJoin(garage, eq(vehicle.garageId, garage.id))
    .where(and(eq(vehicle.qrToken, token), isNull(vehicle.deletedAt), isNull(garage.deletedAt)));
  return row && (await countVisitsByRegistration(row.registrationKey)) > 0 ? row : null;
}

/**
 * The vehicle page's Service History tab: visits at every garage, for anyone with Vehicles V
 * on a vehicle of their own garage. Null when the vehicle isn't theirs.
 */
export async function getVehicleServiceHistory(vehicleId: string) {
  const ctx = await requireModule("vehicles");
  if (!isUuid(vehicleId)) return null;
  const [own] = await db
    .select({ key: vehicle.registrationKey })
    .from(vehicle)
    .where(liveInGarage(vehicle, ctx.garage.id, eq(vehicle.id, vehicleId)));
  if (!own) return null;
  const visits = await historyByRegistration(own.key);
  return visits.map((v) => ({ ...v, isOwnGarage: v.garageId === ctx.garage.id }));
}
