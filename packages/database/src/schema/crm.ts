import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { contactChannel, customerType, vehicleStatus } from "./enums";
import { pk, rowVersion, softDelete, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { city, fuelMaster, state, transmissionMaster, vehicleVariant } from "./platform";
import { garage } from "./tenancy";

/*
 * Customers and vehicles belong to the garage (shared by all its branches).
 */

export const customer = pgTable(
  "customer",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    code: text().notNull(), // CU-2202
    type: customerType().notNull().default("individual"),
    name: text().notNull(),
    companyName: text(),
    /** E.164 (+919829012345). Duplicates are flagged in the UI, not blocked (shared family numbers). */
    phone: text().notNull(),
    whatsapp: text(),
    email: text(),
    dateOfBirth: date(),
    gender: text(),
    gstin: text(),
    addressLine1: text(),
    addressLine2: text(),
    cityId: uuid().references(() => city.id, { onDelete: "set null" }),
    stateId: uuid().references(() => state.id, { onDelete: "set null" }),
    pincode: text(),
    preferredChannel: contactChannel().notNull().default("whatsapp"),
    referredById: uuid(),
    tags: text().array().notNull().default([]),
    notes: text(),
    marketingOptIn: text(), // consent source + timestamp string; null = no consent recorded
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    rowVersion: rowVersion(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("customer_garage_code_uq").on(t.garageId, t.code),
    index("customer_garage_phone_idx").on(t.garageId, t.phone),
    index("customer_garage_name_idx").on(t.garageId, t.name),
    index("customer_garage_created_idx").on(t.garageId, t.createdAt),
  ],
);

export const vehicle = pgTable(
  "vehicle",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    /** Current owner; history in vehicle_ownership. */
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "restrict" }),
    variantId: uuid().references(() => vehicleVariant.id, { onDelete: "set null" }),
    /** Snapshot text so records survive master edits and allow vehicles not in the master. */
    make: text().notNull(),
    model: text().notNull(),
    variant: text(),
    /** As entered (RJ-14-CB-7781) and normalised for lookup/uniqueness (RJ14CB7781). */
    registrationNo: text().notNull(),
    registrationKey: text().notNull(),
    vin: text(),
    engineNo: text(),
    year: smallint(),
    fuel: text().references(() => fuelMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
    transmission: text().references(() => transmissionMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
    colour: text(),
    /** For services priced by size. Null until someone sets it; the Vehicle Master suggests one. */
    carSize: text(),
    odometerKm: integer(),
    insuranceProvider: text(),
    insurancePolicyNo: text(),
    insuranceExpiry: date(),
    pucExpiry: date(),
    rcExpiry: date(),
    warrantyExpiry: date(),
    nextServiceDue: date(),
    nextServiceKm: integer(),
    /** Random token behind the windscreen QR sticker's public history page. */
    qrToken: text().notNull(),
    status: vehicleStatus().notNull().default("active"),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    rowVersion: rowVersion(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    check("vehicle_car_size_check", sql`${t.carSize} in ('hatchback', 'sedan', 'suv', 'luxury')`),
    uniqueIndex("vehicle_garage_reg_uq").on(t.garageId, t.registrationKey).where(sql`${t.deletedAt} is null`),
    uniqueIndex("vehicle_qr_token_uq").on(t.qrToken),
    // Service history across garages: every garage's row for one registration.
    index("vehicle_registration_key_idx").on(t.registrationKey).where(sql`${t.deletedAt} is null`),
    index("vehicle_garage_customer_idx").on(t.garageId, t.customerId),
    // Reminder sweeps: insurance / PUC due soon.
    index("vehicle_garage_insurance_idx").on(t.garageId, t.insuranceExpiry),
    index("vehicle_garage_puc_idx").on(t.garageId, t.pucExpiry),
    // Vehicles list (newest first) and live-vehicle counts.
    index("vehicle_garage_created_idx").on(t.garageId, t.createdAt).where(sql`${t.deletedAt} is null`),
  ],
);

export const vehicleOwnership = pgTable(
  "vehicle_ownership",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicle.id, { onDelete: "cascade" }),
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "restrict" }),
    fromAt: tstz().notNull().defaultNow(),
    toAt: tstz(),
    changedBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [index("vehicle_ownership_vehicle_idx").on(t.vehicleId, t.fromAt)],
);
