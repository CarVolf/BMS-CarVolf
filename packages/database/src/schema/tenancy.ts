import { sql } from "drizzle-orm";
import { boolean, check, customType, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import {
  attendanceSource,
  attendanceStatus,
  bayType,
  billingCycle,
  changeRequestStatus,
  employmentType,
  garageStatus,
  garageType,
  leaveStatus,
  leaveType,
  recordStatus,
  subscriptionStatus,
} from "./enums";
import { money, pk, rateBp, softDelete, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { addon, city, plan, serviceCategory, serviceMaster, state } from "./platform";

/*
 * Tenant layer. A garage is the tenant; every table below and in the domain files
 * carries garage_id, and every query filters by it (see src/server/auth/session.ts).
 */

export const garage = pgTable(
  "garage",
  {
    id: pk(),
    /** Prefix for Job IDs (CVG001_0142). CVG + number by default; 3–16 of A–Z, 0–9, "-". */
    code: text().notNull().unique(),
    name: text().notNull(),
    legalName: text(),
    type: garageType().notNull().default("independent"),
    status: garageStatus().notNull().default("pending"),
    gstin: text(),
    pan: text(),
    phone: text(),
    email: text(),
    website: text(),
    tagline: text(),
    description: text(),
    establishedYear: smallint(),
    logoKey: text(),
    coverKey: text(),
    /**
     * The garage's own primary colour for the staff app, "#RRGGBB" (stored uppercase). Set by the owner,
     * used only while the garage's subscription is `active`; kept when it lapses so it comes back on renewal.
     */
    brandColor: text(),
    /** Public listing preferences, social links, business hours etc. */
    profile: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    requiresApproval: boolean().notNull().default(true),
    approvedAt: tstz(),
    approvedBy: text().references((): AnyPgColumn => user.id, { onDelete: "set null" }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index("garage_status_idx").on(t.status),
    check("garage_brand_color_hex", sql`${t.brandColor} is null or ${t.brandColor} ~ '^#[0-9A-Fa-f]{6}$'`),
  ],
);

export const branch = pgTable(
  "branch",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    code: text().notNull(),
    name: text().notNull(),
    inheritProducts: boolean().notNull().default(true),
    type: text(), // workshop, body shop, detailing studio…
    isPrimary: boolean().notNull().default(false),
    /** Branch-level GSTIN (a garage registered in several states has one per state). */
    gstin: text(),
    addressLine1: text(),
    addressLine2: text(),
    cityId: uuid().references(() => city.id, { onDelete: "set null" }),
    stateId: uuid().references(() => state.id, { onDelete: "set null" }),
    pincode: text(),
    phone: text(),
    email: text(),
    upiId: text(),
    /** Bank details, hours, facilities, payment methods. Bank data is shown masked in the UI. */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    managerStaffId: uuid(), // FK added via staff relation; kept loose to avoid a cycle
    status: recordStatus().notNull().default("active"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("branch_garage_id_uq").on(t.garageId, t.id),
    uniqueIndex("branch_garage_code_uq").on(t.garageId, t.code).where(sql`${t.deletedAt} is null`),
    // At most one primary branch per garage.
    uniqueIndex("branch_garage_primary_uq").on(t.garageId).where(sql`${t.isPrimary} and ${t.deletedAt} is null`),
  ],
);

/** Platform entitlement, preserved across business backup restores. */
export const garageProduct = pgTable("garage_product", {
  garageId: uuid().notNull().references(() => garage.id, { onDelete: "cascade" }),
  productKey: text().notNull(),
  enabled: boolean().notNull().default(true),
  reason: text(),
  updatedBy: text().references(() => user.id, { onDelete: "set null" }),
  updatedAt: tstz().notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.garageId, t.productKey] }),
  check("garage_product_key_check", sql`${t.productKey} in ('garage', 'inventory', 'detailing')`)]);

/** Only used when branch.inheritProducts is false. Empty then means no products. */
export const branchProduct = pgTable("branch_product", {
  garageId: uuid().notNull().references(() => garage.id, { onDelete: "cascade" }),
  branchId: uuid().notNull(),
  productKey: text().notNull(),
}, (t) => [primaryKey({ columns: [t.garageId, t.branchId, t.productKey] }),
  foreignKey({ columns: [t.garageId, t.branchId], foreignColumns: [branch.garageId, branch.id] }).onDelete("cascade"),
  check("branch_product_key_check", sql`${t.productKey} in ('garage', 'inventory', 'detailing')`)]);

// ---------- Subscription ----------

export const garageSubscription = pgTable(
  "garage_subscription",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    planId: uuid()
      .notNull()
      .references(() => plan.id, { onDelete: "restrict" }),
    cycle: billingCycle().notNull().default("monthly"),
    status: subscriptionStatus().notNull().default("trialing"),
    seats: integer(),
    price: money(), // agreed price for this period (custom for Enterprise)
    trialEndsAt: tstz(),
    currentPeriodStart: tstz().notNull(),
    currentPeriodEnd: tstz().notNull(),
    cancelledAt: tstz(),
    ...timestamps,
  },
  (t) => [
    index("garage_subscription_garage_idx").on(t.garageId, t.currentPeriodEnd),
    // One live subscription per garage; history rows are kept.
    uniqueIndex("garage_subscription_live_uq")
      .on(t.garageId)
      .where(sql`${t.status} in ('trialing','active','past_due')`),
  ],
);

export const garageAddon = pgTable(
  "garage_addon",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    addonId: uuid()
      .notNull()
      .references(() => addon.id, { onDelete: "restrict" }),
    quantity: integer().notNull().default(1),
    startsAt: tstz().notNull().defaultNow(),
    endsAt: tstz(),
    ...timestamps,
  },
  (t) => [index("garage_addon_garage_idx").on(t.garageId)],
);

/** Platform "Garage Features": switch a module on/off for one garage, overriding its plan. */
export const garageModuleOverride = pgTable(
  "garage_module_override",
  {
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    moduleKey: text().notNull(),
    enabled: boolean().notNull(),
    reason: text(),
    updatedBy: text().references(() => user.id, { onDelete: "set null" }),
    updatedAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.garageId, t.moduleKey] })],
);

/**
 * Service categories left unticked for a garage in the Add Garage wizard. Their services are never
 * added to the garage's catalogue (garage-sync.ts). No row means the garage offers the category, so
 * categories added to Service Master later reach every garage. Not in use since garages manage
 * their own services (Dec 2026).
 */
export const garageServiceCategoryExclusion = pgTable(
  "garage_service_category_exclusion",
  {
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    categoryId: uuid()
      .notNull()
      .references(() => serviceCategory.id, { onDelete: "cascade" }),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.garageId, t.categoryId] })],
);

/** Business-detail changes (e.g. branch GSTIN) that need CarVolf approval. */
export const garageChangeRequest = pgTable(
  "garage_change_request",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    entityType: text().notNull(), // garage, branch
    entityId: uuid().notNull(),
    field: text().notNull(),
    currentValue: jsonb(),
    requestedValue: jsonb().notNull(),
    status: changeRequestStatus().notNull().default("pending"),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
    reviewedBy: text().references(() => user.id, { onDelete: "set null" }),
    reviewedAt: tstz(),
    reviewNote: text(),
    ...timestamps,
  },
  (t) => [
    index("garage_change_request_status_idx").on(t.status, t.createdAt),
    // One pending request per field, so two people saving at once can't both file one.
    uniqueIndex("garage_change_request_pending_uq")
      .on(t.garageId, t.entityType, t.entityId, t.field)
      .where(sql`${t.status} = 'pending'`),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/**
 * The supporting file CarVolf attaches when it approves or rejects a change request (a GST
 * certificate, an ownership proof). Optional, one per request: a PDF up to 3 MB, or an image stored at most 256 KB. Kept in the database,
 * not public storage: it is served only to console users with the approvals area
 * (src/app/admin/approvals/[id]/file).
 */
export const changeRequestFile = pgTable("change_request_file", {
  id: pk(),
  requestId: uuid()
    .notNull()
    .unique()
    .references(() => garageChangeRequest.id, { onDelete: "cascade" }),
  garageId: uuid()
    .notNull()
    .references(() => garage.id, { onDelete: "cascade" }),
  fileName: text().notNull(),
  contentType: text().notNull(),
  size: integer().notNull(),
  data: bytea().notNull(),
  uploadedBy: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: tstz().notNull().defaultNow(),
});

/** Settings per garage, grouped by key: company, tax, numbering, alerts, documents. */
export const garageSetting = pgTable(
  "garage_setting",
  {
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    key: text().notNull(),
    value: jsonb().notNull(),
    updatedBy: text().references(() => user.id, { onDelete: "set null" }),
    updatedAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.garageId, t.key] })],
);

/** Default tax rates by category with HSN/SAC (Labour, Spare Parts, Lubricants, Batteries…). */
export const taxRate = pgTable(
  "tax_rate",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    category: text().notNull(),
    hsnSac: text(),
    rate: rateBp().notNull(),
    isDefault: boolean().notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex("tax_rate_garage_category_uq").on(t.garageId, t.category)],
);

// ---------- Roles and staff ----------

/**
 * Garage roles. System templates (Admin, Manager, Service Advisor, Technician, QC Inspector,
 * Receptionist, Store Keeper, Accountant) are copied into each garage at onboarding, then
 * editable. permissions = { [moduleKey]: ["view","create","edit","delete","export","settings"] }.
 */
export const role = pgTable(
  "role",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    key: text().notNull(), // garage_admin, manager, service_advisor… or custom slug
    name: text().notNull(),
    description: text(),
    isSystem: boolean().notNull().default(false), // template-derived; cannot be deleted
    permissions: jsonb().$type<Record<string, string[]>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [uniqueIndex("role_garage_key_uq").on(t.garageId, t.key)],
);

/**
 * A person who works at the garage. Login is optional (user_id null for staff who never sign in,
 * e.g. some drivers or helpers), so job assignment and attendance don't depend on accounts.
 */
export const staff = pgTable(
  "staff",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    userId: text().references(() => user.id, { onDelete: "set null" }),
    roleId: uuid().references(() => role.id, { onDelete: "set null" }),
    employeeCode: text().notNull(), // CVG001_0012
    name: text().notNull(),
    phone: text(),
    email: text(),
    department: text(),
    designation: text(),
    employmentType: employmentType().notNull().default("full_time"),
    shift: text(),
    joiningDate: date(),
    reportingToId: uuid(),
    /** Monthly salary in paise. Visible only with the staff "settings" right. */
    salary: money(),
    skills: text().array().notNull().default([]),
    /** Per-person View / Edit / Delete that replace the role's rights for those modules: { [moduleKey]: ["view","edit","delete"] }. */
    permissionOverrides: jsonb().$type<Record<string, string[]>>(),
    isDriver: boolean().notNull().default(false),
    emergencyContact: jsonb().$type<{ name?: string; phone?: string; relation?: string }>(),
    avatarKey: text(),
    status: recordStatus().notNull().default("active"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("staff_garage_code_uq").on(t.garageId, t.employeeCode),
    // A login maps to at most one staff record per garage.
    uniqueIndex("staff_garage_user_uq").on(t.garageId, t.userId).where(sql`${t.userId} is not null`),
    index("staff_garage_status_idx").on(t.garageId, t.status),
  ],
);

/** Branches a staff member can work in and see (the header branch switcher). */
export const staffBranch = pgTable(
  "staff_branch",
  {
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    isHome: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.branchId] }), index("staff_branch_branch_idx").on(t.branchId)],
);

/**
 * One row per person per day once something is recorded: a check-in, a manager's mark or an
 * approved leave. Days with no row are derived (week off, holiday, absent once the day has passed).
 * Late and overtime minutes are worked out against the person's shift when the row is written.
 */
export const staffAttendance = pgTable(
  "staff_attendance",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    day: date().notNull(),
    status: attendanceStatus().notNull(),
    checkIn: tstz(),
    checkOut: tstz(),
    lateMinutes: integer().notNull().default(0),
    overtimeMinutes: integer().notNull().default(0),
    source: attendanceSource().notNull().default("manager"),
    checkOutSource: attendanceSource(),
    /** Self check-in: the garage QR code was entered or scanned. */
    qrVerified: boolean().notNull().default(false),
    /** Self check-in: metres from the garage. Coordinates themselves are never stored. */
    checkInDistanceM: integer(),
    /** Leave days (status leave, or half_day from a half-day leave). */
    leaveType: leaveType(),
    leaveRequestId: uuid().references((): AnyPgColumn => leaveRequest.id, { onDelete: "set null" }),
    note: text(),
    markedBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("staff_attendance_staff_day_uq").on(t.staffId, t.day),
    index("staff_attendance_garage_day_idx").on(t.garageId, t.day),
    index("staff_attendance_leave_request_idx").on(t.leaveRequestId),
  ],
);

/** A leave application. Approving it writes staff_attendance rows for its working days. */
export const leaveRequest = pgTable(
  "leave_request",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    type: leaveType().notNull(),
    fromDay: date().notNull(),
    toDay: date().notNull(),
    halfDay: boolean().notNull().default(false),
    reason: text().notNull(),
    status: leaveStatus().notNull().default("pending"),
    appliedBy: text().references(() => user.id, { onDelete: "set null" }),
    decidedBy: text().references(() => user.id, { onDelete: "set null" }),
    decidedAt: tstz(),
    ...timestamps,
  },
  (t) => [index("leave_request_garage_status_idx").on(t.garageId, t.status), index("leave_request_staff_idx").on(t.staffId, t.fromDay)],
);

/** Garage holidays: no one is marked absent on these days and leave doesn't count them. */
export const holiday = pgTable(
  "holiday",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    day: date().notNull(),
    name: text().notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("holiday_garage_day_uq").on(t.garageId, t.day)],
);

export const bay = pgTable(
  "bay",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    name: text().notNull(), // Lift 2
    type: bayType().notNull().default("flat"),
    isActive: boolean().notNull().default(true),
    sortOrder: smallint().notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex("bay_branch_name_uq").on(t.branchId, t.name)],
);

/**
 * The garage's own services (Settings → Services). branch_id null = all branches.
 * Rows with a service_master_id are copies CarVolf gave garages before Dec 2026: no list or picker
 * offers them (core features/services/scope.ts), but older estimates, job cards and invoices point
 * at them, so they are never deleted.
 */
export const garageService = pgTable(
  "garage_service",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    branchId: uuid().references(() => branch.id, { onDelete: "cascade" }),
    serviceMasterId: uuid().references(() => serviceMaster.id, { onDelete: "set null" }),
    name: text().notNull(),
    category: text(),
    sacCode: text(),
    price: money().notNull(),
    /** Paise by car size (hatchback, sedan, suv, luxury), where it differs from `price`. */
    sizePrices: jsonb().$type<Record<string, number>>(),
    priceIncludesTax: boolean().notNull().default(false),
    priceMayVary: boolean().notNull().default(false),
    minutes: integer().notNull(),
    taxRate: rateBp().notNull().default(1800),
    warrantyDays: integer(),
    isMemberOnly: boolean().notNull().default(false),
    isVisibleToCustomers: boolean().notNull().default(true),
    isFeatured: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    /** Deleted by the garage but used on an estimate, job card or invoice: hidden everywhere, kept for those documents. */
    deletedAt: tstz(),
    ...timestamps,
  },
  (t) => [
    index("garage_service_garage_idx").on(t.garageId, t.isActive),
    // Two partial indexes because NULL branch_id values never collide in a plain unique index.
    uniqueIndex("garage_service_master_uq")
      .on(t.garageId, t.serviceMasterId)
      .where(sql`${t.serviceMasterId} is not null and ${t.branchId} is null`),
    uniqueIndex("garage_service_branch_master_uq")
      .on(t.garageId, t.branchId, t.serviceMasterId)
      .where(sql`${t.serviceMasterId} is not null and ${t.branchId} is not null`),
  ],
);

/**
 * Support access: a Super Admin working inside one garage from the console ("Open Garage"), G2 in
 * docs/security/rbac-permission-matrix.md. One row per opening: one garage, a reason, and a fixed
 * expiry. The support cookie carries only this row's id; every request re-checks the row, so ending
 * it (Exit, a newer grant, the admin being disabled) or reaching expires_at ends access at once.
 */
export const supportGrant = pgTable(
  "support_grant",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    adminUserId: text().references(() => user.id, { onDelete: "set null" }),
    reason: text().notNull(),
    createdAt: tstz().notNull().defaultNow(),
    expiresAt: tstz().notNull(),
    endedAt: tstz(),
    /** exited, replaced (a newer grant), admin_disabled */
    endReason: text(),
  },
  (t) => [index("support_grant_admin_open_idx").on(t.adminUserId, t.endedAt), index("support_grant_garage_created_idx").on(t.garageId, t.createdAt)],
);

/**
 * No longer written (22 Dec 2026): Super Admins now open Vehicles & Customers directly, without a
 * reason or time limit. Kept for the record of earlier access. Each list and profile view is
 * still logged in security_event.
 */
export const directoryGrant = pgTable(
  "directory_grant",
  {
    id: pk(),
    adminUserId: text().references(() => user.id, { onDelete: "set null" }),
    reason: text().notNull(),
    createdAt: tstz().notNull().defaultNow(),
    expiresAt: tstz().notNull(),
    endedAt: tstz(),
    /** exited, replaced (a newer grant) */
    endReason: text(),
  },
  (t) => [index("directory_grant_admin_open_idx").on(t.adminUserId, t.endedAt)],
);

/**
 * Support code: a one-time 6-digit code a Garage Admin issues so CarVolf support can open their
 * garage (Open Garage needs it). Only an HMAC of the code is kept, bound to the row id. One live
 * code per garage: issuing a new one revokes the old. Used once, expires, and locks after
 * SUPPORT_CODE_MAX_ATTEMPTS wrong tries.
 */
export const supportAccessCode = pgTable(
  "support_access_code",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    codeHash: text().notNull(),
    createdByUserId: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: tstz().notNull().defaultNow(),
    expiresAt: tstz().notNull(),
    attempts: integer().notNull().default(0),
    usedAt: tstz(),
    usedByUserId: text().references(() => user.id, { onDelete: "set null" }),
    supportGrantId: uuid().references(() => supportGrant.id, { onDelete: "set null" }),
    revokedAt: tstz(),
  },
  (t) => [index("support_access_code_garage_created_idx").on(t.garageId, t.createdAt)],
);
