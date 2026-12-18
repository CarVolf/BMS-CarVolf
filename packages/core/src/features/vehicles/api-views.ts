import "server-only";
import { eq } from "drizzle-orm";
import { fuelMaster, transmissionMaster } from "@bms-carvolf/database/schema";
import { db } from "../../server/db";
import type { ListParams } from "../../lib/list-params";
import { getVehicle, listVehicles, type VehicleListFilters, type VehicleRow } from "./queries";

/*
 * /api/v1/vehicles: the web's Vehicles list and vehicle page for the mobile app, built on the web's
 * own listVehicles and getVehicle (garage-scoped, vehicles/view). Only the fields a phone shows: no
 * QR token, no audit columns. Dates are ISO strings (date-only fields stay "YYYY-MM-DD").
 */

/** The list's status filter: the statuses the web shows (displayStatus). */
export const VEHICLE_STATUS_FILTERS = ["in_workshop", "active", "inactive"] as const;

/** The list filters from a query string or a JSON body; anything unknown is dropped. */
export function vehicleFilters(input: { status?: unknown; fuel?: unknown }): VehicleListFilters {
  const status = typeof input.status === "string" && (VEHICLE_STATUS_FILTERS as readonly string[]).includes(input.status) ? input.status : undefined;
  // listVehicles checks the fuel code's shape again.
  const fuel = typeof input.fuel === "string" && input.fuel.trim() ? input.fuel.trim() : undefined;
  return { status, fuel };
}

function listItem(r: VehicleRow) {
  return {
    id: r.id,
    registrationNo: r.registrationNo,
    make: r.make,
    model: r.model,
    variant: r.variant,
    year: r.year,
    fuel: r.fuel,
    fuelName: r.fuelName,
    status: r.status,
    owner: { id: r.ownerId, name: r.ownerName, phone: r.ownerPhone },
    lastService: r.lastService,
  };
}

/** One page of the Vehicles list, newest first unless [params] sorts it. */
export async function vehiclesPage(params: ListParams, filters: VehicleListFilters) {
  const { rows, total } = await listVehicles(params, filters);
  return { rows: rows.map(listItem), total: Number(total), page: params.page, size: params.size };
}

async function optionName(table: typeof fuelMaster | typeof transmissionMaster, code: string | null): Promise<string | null> {
  if (!code) return null;
  const [row] = await db.select({ name: table.name }).from(table).where(eq(table.code, code));
  return row?.name ?? null;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/** The vehicle page: details, owner, documents' due dates and its last 50 visits. Null when it isn't in this garage. */
export async function vehicleView(id: string) {
  const found = await getVehicle(id);
  if (!found) return null;
  const v = found.vehicle;
  const [fuelName, transmissionName] = await Promise.all([optionName(fuelMaster, v.fuel), optionName(transmissionMaster, v.transmission)]);
  return {
    id: v.id,
    registrationNo: v.registrationNo,
    make: v.make,
    model: v.model,
    variant: v.variant,
    year: v.year,
    fuel: v.fuel,
    fuelName,
    transmission: v.transmission,
    transmissionName,
    colour: v.colour,
    vin: v.vin,
    engineNo: v.engineNo,
    odometerKm: v.odometerKm,
    status: found.status,
    openJobs: found.openJobs,
    lastService: iso(found.lastService),
    owner: found.owner,
    insurance: { provider: v.insuranceProvider, policyNo: v.insurancePolicyNo, expiry: v.insuranceExpiry },
    pucExpiry: v.pucExpiry,
    rcExpiry: v.rcExpiry,
    warrantyExpiry: v.warrantyExpiry,
    nextService: { due: v.nextServiceDue, km: v.nextServiceKm },
    notes: v.notes,
    jobs: found.jobs.map((j) => ({ id: j.id, jobNumber: j.jobNumber, stage: j.stage, checkedInAt: iso(j.checkedInAt), complaint: j.complaint, odometerIn: j.odometerIn })),
  };
}
