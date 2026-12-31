import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { customerLinkStatus } from "./enums";
import { pk, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { fuelMaster } from "./platform";
import { garage } from "./tenancy";

/*
 * Car owners who sign in to the CarVolf customer app (docs/architecture/customer-app.md). Kept apart
 * from staff identity (auth.ts): these are Better Auth's core tables under other names, so a customer
 * token can never resolve to a staff user. Only CarVolf-API's customer sign-in writes the first four.
 */

export const customerAccount = pgTable(
  "customer_account",
  {
    id: text().primaryKey(),
    /** Empty until they give it. */
    name: text().notNull(),
    /**
     * Who the customer is: proven by a one-time code or by Google, and stored in lower case. Not shared with
     * garages; staff are only told when it matches one of their own customers.
     */
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    /**
     * E.164, for garages to call. Typed by the customer and checked by nobody, so it must never sign anyone in,
     * find an account or open a record. Not unique: families share numbers.
     */
    phoneNumber: text(),
    /** When they agreed to CarVolf keeping and sharing their details, and which wording they saw. */
    consentAt: tstz(),
    consentVersion: text(),
    ...timestamps,
  },
  (t) => [check("customer_account_email_lower", sql`${t.email} = lower(${t.email})`)],
);

export const customerSession = pgTable(
  "customer_session",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => customerAccount.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    expiresAt: tstz().notNull(),
    ipAddress: text(),
    userAgent: text(),
    ...timestamps,
  },
  (t) => [index("customer_session_user_idx").on(t.userId)],
);

export const customerAuthAccount = pgTable(
  "customer_auth_account",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => customerAccount.id, { onDelete: "cascade" }),
    accountId: text().notNull(),
    providerId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: tstz(),
    refreshTokenExpiresAt: tstz(),
    scope: text(),
    password: text(),
    ...timestamps,
  },
  (t) => [
    index("customer_auth_account_user_idx").on(t.userId),
    // One CarVolf account for each Google account (account_id is Google's `sub`).
    uniqueIndex("customer_auth_account_provider_uq").on(t.providerId, t.accountId),
  ],
);

export const customerVerification = pgTable(
  "customer_verification",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    /** Never the code itself: a keyed hash (customer-app.md §3). */
    value: text().notNull(),
    expiresAt: tstz().notNull(),
    ...timestamps,
  },
  (t) => [index("customer_verification_identifier_idx").on(t.identifier)],
);

/** The customer's own vehicles, whichever garage they go to. A garage's record is `vehicle`. */
export const customerAccountVehicle = pgTable(
  "customer_account_vehicle",
  {
    id: pk(),
    customerAccountId: text()
      .notNull()
      .references(() => customerAccount.id, { onDelete: "cascade" }),
    registrationNo: text().notNull(),
    registrationKey: text().notNull(),
    make: text().notNull(),
    model: text().notNull(),
    fuel: text().references(() => fuelMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
    /** When it was added or last chosen. The latest is the current vehicle: shown first, and picked first when booking. */
    currentSince: tstz().notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [uniqueIndex("customer_account_vehicle_reg_uq").on(t.customerAccountId, t.registrationKey)],
);

/**
 * One customer's registration with one garage. The customer asks; only the garage links it to one of
 * its own customer records. A match is never enough: nobody checks the mobile number, and staff can mistype an
 * email, which would show one person's visits to another.
 */
export const customerLink = pgTable(
  "customer_link",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    customerAccountId: text()
      .notNull()
      .references(() => customerAccount.id, { onDelete: "cascade" }),
    /** The car they registered with; added to the garage when it accepts. */
    accountVehicleId: uuid().references(() => customerAccountVehicle.id, { onDelete: "set null" }),
    status: customerLinkStatus().notNull().default("requested"),
    /**
     * The garage's customer record, once linked. No foreign key: restoring a garage backup deletes and
     * re-inserts customers under the same ids, and a cascade would drop the customer's access with them.
     * Readers join `customer` on the id and garage, so a record that no longer exists shows nothing.
     */
    customerId: uuid(),
    decidedAt: tstz(),
    decidedBy: text().references(() => user.id, { onDelete: "set null" }),
    declineReason: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("customer_link_garage_account_uq").on(t.garageId, t.customerAccountId),
    // One sign-in per customer record.
    uniqueIndex("customer_link_customer_uq").on(t.garageId, t.customerId).where(sql`${t.status} = 'linked'`),
    index("customer_link_garage_status_idx").on(t.garageId, t.status, t.createdAt),
    index("customer_link_account_idx").on(t.customerAccountId),
    check("customer_link_linked_customer", sql`${t.status} <> 'linked' or ${t.customerId} is not null`),
  ],
);
