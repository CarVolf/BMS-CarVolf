import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../../server/db";
import { city, customer, job, jobEvent, staff, user, vehicle } from "@bms-carvolf/database/schema";

/*
 * Visit reads shared by every service screen. These take the garage id from a page or action
 * that has already passed requireModule/assertCan for its own module; they never trust a
 * client-supplied garage.
 */

export type JobSummary = {
  id: string;
  jobNumber: string;
  /** The product line the visit is for (config/products). */
  productKey: string;
  stage: (typeof job.stage.enumValues)[number];
  branchId: string;
  source: (typeof job.source.enumValues)[number];
  complaint: string | null;
  odometerIn: number | null;
  fuelIn: (typeof job.fuelIn.enumValues)[number] | null;
  checkedInAt: Date;
  reopenedFromJobId: string | null;
  customer: {
    id: string;
    name: string;
    phone: string;
    gstin: string | null;
    type: string;
    email: string | null;
    dateOfBirth: string | null;
    gender: string | null;
    /** One line: street, area, city, PIN. */
    address: string | null;
  };
  vehicle: {
    id: string;
    registrationNo: string;
    make: string;
    model: string;
    variant: string | null;
    fuelType: string | null;
    vin: string | null;
    transmission: string | null;
    colour: string | null;
    year: number | null;
  };
  advisor: { id: string; name: string } | null;
  /** Someone other than the owner brought the vehicle in; never the billed customer. */
  broughtBy: { customerId: string | null; name: string; phone: string | null; relation: string | null; authorized: boolean | null } | null;
};

export async function getJobSummary(garageId: string, jobId: string): Promise<JobSummary | null> {
  const [row] = await db
    .select({
      id: job.id,
      jobNumber: job.jobNumber,
      productKey: job.productKey,
      stage: job.stage,
      branchId: job.branchId,
      source: job.source,
      complaint: job.complaint,
      odometerIn: job.odometerIn,
      fuelIn: job.fuelIn,
      checkedInAt: job.checkedInAt,
      reopenedFromJobId: job.reopenedFromJobId,
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerGstin: customer.gstin,
      customerType: customer.type,
      customerEmail: customer.email,
      customerDob: customer.dateOfBirth,
      customerGender: customer.gender,
      customerAddress1: customer.addressLine1,
      customerAddress2: customer.addressLine2,
      customerPincode: customer.pincode,
      customerCity: city.name,
      vehicleId: vehicle.id,
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      variant: vehicle.variant,
      // Names from the Vehicle Master (fuel_master, transmission_master); outer columns fully qualified.
      fuelType: sql<string | null>`coalesce((select f.name from fuel_master f where f.code = "vehicle"."fuel"), "vehicle"."fuel")`,
      vin: vehicle.vin,
      transmission: sql<string | null>`coalesce((select t.name from transmission_master t where t.code = "vehicle"."transmission"), "vehicle"."transmission")`,
      colour: vehicle.colour,
      year: vehicle.year,
      advisorId: staff.id,
      advisorName: staff.name,
      broughtByCustomerId: job.broughtByCustomerId,
      broughtByName: job.broughtByName,
      broughtByPhone: job.broughtByPhone,
      broughtByRelation: job.broughtByRelation,
      broughtByAuthorized: job.broughtByAuthorized,
    })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .leftJoin(city, eq(city.id, customer.cityId))
    .leftJoin(staff, eq(staff.id, job.advisorStaffId))
    .where(and(eq(job.id, jobId), eq(job.garageId, garageId)));
  if (!row) return null;
  return {
    id: row.id,
    jobNumber: row.jobNumber,
    productKey: row.productKey,
    stage: row.stage,
    branchId: row.branchId,
    source: row.source,
    complaint: row.complaint,
    odometerIn: row.odometerIn,
    fuelIn: row.fuelIn,
    checkedInAt: row.checkedInAt,
    reopenedFromJobId: row.reopenedFromJobId,
    customer: {
      id: row.customerId,
      name: row.customerName,
      phone: row.customerPhone,
      gstin: row.customerGstin,
      type: row.customerType,
      email: row.customerEmail,
      dateOfBirth: row.customerDob,
      gender: row.customerGender,
      address: [row.customerAddress1, row.customerAddress2, row.customerCity, row.customerPincode].filter(Boolean).join(", ") || null,
    },
    vehicle: {
      id: row.vehicleId,
      registrationNo: row.registrationNo,
      make: row.make,
      model: row.model,
      variant: row.variant,
      fuelType: row.fuelType,
      vin: row.vin,
      transmission: row.transmission,
      colour: row.colour,
      year: row.year,
    },
    advisor: row.advisorId ? { id: row.advisorId, name: row.advisorName! } : null,
    broughtBy: row.broughtByName
      ? { customerId: row.broughtByCustomerId, name: row.broughtByName, phone: row.broughtByPhone, relation: row.broughtByRelation, authorized: row.broughtByAuthorized }
      : null,
  };
}

export type JobEventRow = { id: string; type: string; message: string | null; actor: string | null; at: Date };

export async function getJobTimeline(garageId: string, jobId: string, limit = 100): Promise<JobEventRow[]> {
  return db
    .select({ id: jobEvent.id, type: jobEvent.type, message: jobEvent.message, actor: user.name, at: jobEvent.createdAt })
    .from(jobEvent)
    .leftJoin(user, eq(user.id, jobEvent.actorId))
    .where(and(eq(jobEvent.jobId, jobId), eq(jobEvent.garageId, garageId)))
    .orderBy(desc(jobEvent.createdAt), desc(jobEvent.id))
    .limit(limit);
}
