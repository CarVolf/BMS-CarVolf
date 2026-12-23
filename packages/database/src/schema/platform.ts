import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, smallint, text, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { masterStatus, partType, platformAdminRole, recordStatus } from "./enums";
import { money, pk, qty, rateBp, timestamps, tstz } from "./_columns";
import { user } from "./auth";

/*
 * Platform layer: owned by CarVolf, shared by every garage. No garage_id here.
 */

// ---------- CarVolf team ----------

/** Super Admins and Admins of the platform console. Garage staff never appear here. */
/**
 * Console roles a Super Admin defines (Console Settings → Roles): a name and the console areas it
 * opens. Admins linked to a role get its areas; editing the role updates them.
 */
export const platformRole = pgTable("platform_role", {
  id: pk(),
  name: text().notNull().unique(),
  description: text(),
  areas: text().array().notNull().default([]),
  ...timestamps,
});

export const platformAdmin = pgTable("platform_admin", {
  id: pk(),
  userId: text()
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  role: platformAdminRole().notNull().default("admin"),
  /** Areas an Admin may open: garages, plans, branding, vehicle_master, service_master, platform_settings. */
  areas: text().array().notNull().default([]),
  /** Console role the areas come from (Admins only); null = areas ticked one by one. */
  platformRoleId: uuid().references((): AnyPgColumn => platformRole.id, { onDelete: "set null" }),
  status: recordStatus().notNull().default("invited"),
  invitedBy: text().references(() => user.id, { onDelete: "set null" }),
  ...timestamps,
});

// ---------- Plans and feature gating ----------

/**
 * Module keys are defined in code (src/config/modules.ts) so routes, nav and gating share one list.
 * The database only records which keys a plan or garage has.
 */
export const plan = pgTable("plan", {
  id: pk(),
  code: text().notNull().unique(), // free, professional, business, enterprise
  name: text().notNull(),
  description: text(),
  priceMonthly: money(), // null = contact sales
  priceYearly: money(),
  maxBranches: integer(), // null = unlimited
  maxStaff: integer(),
  maxVehiclesPerMonth: integer(),
  trialDays: smallint().notNull().default(30),
  isPopular: boolean().notNull().default(false),
  isPublic: boolean().notNull().default(true),
  isActive: boolean().notNull().default(true),
  sortOrder: smallint().notNull().default(0),
  /**
   * Set when a Super Admin deletes a plan garages have been on: it leaves every list and picker,
   * and old subscriptions keep pointing at it so their history stays whole.
   */
  archivedAt: tstz(),
  ...timestamps,
});

export const planModule = pgTable(
  "plan_module",
  {
    planId: uuid()
      .notNull()
      .references(() => plan.id, { onDelete: "cascade" }),
    moduleKey: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.moduleKey] })],
);

/** Purchasable extras: WhatsApp Business, extra user, extra branch, AI credits, storage, pick & drop. */
export const addon = pgTable("addon", {
  id: pk(),
  code: text().notNull().unique(),
  name: text().notNull(),
  unit: text().notNull(), // month, booking, user, branch, credit_pack, gb
  price: money().notNull(),
  isActive: boolean().notNull().default(true),
  ...timestamps,
});

/** Which add-ons garages on a plan can buy. A new plan starts with every active add-on; a new add-on is added to every plan. */
export const planAddon = pgTable(
  "plan_addon",
  {
    planId: uuid()
      .notNull()
      .references(() => plan.id, { onDelete: "cascade" }),
    addonId: uuid()
      .notNull()
      .references(() => addon.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.planId, t.addonId] }), index("plan_addon_addon_idx").on(t.addonId)],
);

/** Platform branding (Powered-by seal etc.). Single row keyed by "default". */
/** One email a Super Admin sent from Emails (to Garage Admins or typed addresses), for the history. */
export const ownerEmail = pgTable("owner_email", {
  id: pk(),
  /** update, approval, offer, password_reset */
  kind: text().notNull(),
  subject: text().notNull(),
  /** Who it went to: all, by status or plan, or picked garages. */
  audience: jsonb().notNull(),
  recipients: integer().notNull().default(0),
  sent: integer().notNull().default(0),
  failed: integer().notNull().default(0),
  sentBy: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: tstz().notNull().defaultNow(),
});

export const platformSetting = pgTable("platform_setting", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedBy: text().references(() => user.id, { onDelete: "set null" }),
  updatedAt: tstz().notNull().defaultNow(),
});

// ---------- Location master ----------

export const state = pgTable("state", {
  id: pk(),
  name: text().notNull().unique(),
  code: text().notNull().unique(), // RJ, MH (RTO prefix)
  gstCode: text().notNull().unique(), // 08, 27 (GSTIN prefix; decides CGST+SGST vs IGST)
  isUnionTerritory: boolean().notNull().default(false),
});

export const city = pgTable(
  "city",
  {
    id: pk(),
    stateId: uuid()
      .notNull()
      .references(() => state.id, { onDelete: "restrict" }),
    name: text().notNull(),
  },
  (t) => [uniqueIndex("city_state_name_uq").on(t.stateId, t.name)],
);

// ---------- Vehicle master ----------

/*
 * Option lists for vehicles (Master DB → Vehicle Master → Options). Records store the `code`
 * (petrol, amt, mass_market), which never changes once created; Super Admins edit the name,
 * order and status. A code in use can't be deleted (ON DELETE RESTRICT); set it Inactive.
 */
const vehicleOptionColumns = () => ({
  id: pk(),
  code: text().notNull().unique(),
  name: text().notNull().unique(),
  sortOrder: smallint().notNull().default(0),
  status: masterStatus().notNull().default("active"),
  ...timestamps,
});

export const fuelMaster = pgTable("fuel_master", vehicleOptionColumns());
export const transmissionMaster = pgTable("transmission_master", vehicleOptionColumns());
export const vehicleSegmentMaster = pgTable("vehicle_segment_master", vehicleOptionColumns());

export const vehicleMake = pgTable("vehicle_make", {
  id: pk(),
  name: text().notNull().unique(),
  segment: text()
    .notNull()
    .default("mass_market")
    .references(() => vehicleSegmentMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
  country: text(),
  logoKey: text(),
  status: masterStatus().notNull().default("active"),
  ...timestamps,
});

export const vehicleModel = pgTable(
  "vehicle_model",
  {
    id: pk(),
    makeId: uuid()
      .notNull()
      .references(() => vehicleMake.id, { onDelete: "restrict" }),
    name: text().notNull(),
    bodyType: text(), // hatchback, sedan, suv, muv, pickup… (open list)
    launchYear: smallint(),
    status: masterStatus().notNull().default("active"),
    ...timestamps,
  },
  (t) => [uniqueIndex("vehicle_model_make_name_uq").on(t.makeId, t.name)],
);

export const vehicleVariant = pgTable(
  "vehicle_variant",
  {
    id: pk(),
    modelId: uuid()
      .notNull()
      .references(() => vehicleModel.id, { onDelete: "restrict" }),
    name: text().notNull(), // trim, e.g. "SX(O) Diesel AT"
    fuel: text()
      .notNull()
      .references(() => fuelMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
    transmission: text()
      .notNull()
      .references(() => transmissionMaster.code, { onDelete: "restrict", onUpdate: "cascade" }),
    engineCc: integer(),
    batteryKwh: integer(),
    status: masterStatus().notNull().default("active"),
    ...timestamps,
  },
  (t) => [uniqueIndex("vehicle_variant_model_name_fuel_tx_uq").on(t.modelId, t.name, t.fuel, t.transmission)],
);

// ---------- Service master ----------

export const serviceCategory = pgTable("service_category", {
  id: pk(),
  name: text().notNull().unique(), // Mechanical, Body Shop & Paint, Car Detailing, Electrical, AC Work, Scanning & Updates
  sortOrder: smallint().notNull().default(0),
});

/** Catalogue of services with default price and time; garages override in garage_service. */
export const serviceMaster = pgTable(
  "service_master",
  {
    id: pk(),
    categoryId: uuid()
      .notNull()
      .references(() => serviceCategory.id, { onDelete: "restrict" }),
    name: text().notNull(),
    description: text(),
    sacCode: text(), // 9987 for vehicle repair services
    defaultPrice: money().notNull(),
    defaultMinutes: integer().notNull(),
    taxRate: rateBp().notNull().default(1800),
    status: masterStatus().notNull().default("active"),
    /** Position within its category (the Service Master's drag order, and new garages' catalogue order). */
    sortOrder: smallint().notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex("service_master_category_name_uq").on(t.categoryId, t.name)],
);

/** Which master services each plan offers by default. */
export const planService = pgTable(
  "plan_service",
  {
    planId: uuid()
      .notNull()
      .references(() => plan.id, { onDelete: "cascade" }),
    serviceId: uuid()
      .notNull()
      .references(() => serviceMaster.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.planId, t.serviceId] })],
);

/**
 * Part types a master service uses, with how many (Oil Change → Engine Oil × 4, Oil Filter × 1).
 * Each garage picks its own stock part for a type (garage_service_part); until it does, a job
 * card suggests an in-stock part of that type.
 */
export const serviceMasterPart = pgTable(
  "service_master_part",
  {
    id: pk(),
    serviceId: uuid()
      .notNull()
      .references(() => serviceMaster.id, { onDelete: "cascade" }),
    partCategoryId: uuid()
      .notNull()
      .references(() => partCategoryMaster.id, { onDelete: "cascade" }),
    quantity: qty().notNull().default("1"),
    sortOrder: smallint().notNull().default(0),
  },
  (t) => [uniqueIndex("service_master_part_uq").on(t.serviceId, t.partCategoryId)],
);

// ---------- Parts taxonomy (shared; garages may add their own, see inventory.ts) ----------

export const partCategoryMaster = pgTable("part_category_master", {
  id: pk(),
  name: text().notNull().unique(),
  hsnCode: text(),
  defaultTaxRate: rateBp(),
});

/**
 * Branch facilities garages can tick (Waiting Lounge, Car Wash…). Managed by Super Admins in
 * Master DB → Facility Master; a branch stores the names it offers in branch.details.
 */
export const facilityMaster = pgTable(
  "facility_master",
  {
    id: pk(),
    name: text().notNull().unique(),
    sortOrder: smallint().notNull().default(0),
    ...timestamps,
  },
  (t) => [index("facility_master_sort_idx").on(t.sortOrder, t.name)],
);

export const partBrandMaster = pgTable(
  "part_brand_master",
  {
    id: pk(),
    name: text().notNull().unique(),
    isOem: boolean().notNull().default(false),
  },
  (t) => [index("part_brand_master_oem_idx").on(t.isOem)],
);

/**
 * Inventory Master: CarVolf's shared catalogue of standard items (parts, consumables, tools).
 * Super Admins manage it in the Inventory Master sidebar entry, Inventory Master tab. Garages import an item
 * into their own catalogue (part.inventory_master_id); the copy is the garage's from then on
 * (its own prices, stock and rack), and later master edits don't change it.
 */
export const inventoryMaster = pgTable(
  "inventory_master",
  {
    id: pk(),
    partNumber: text().notNull(), // e.g. BOS-0986AF0134
    name: text().notNull(),
    type: partType().notNull().default("part"),
    categoryId: uuid().references(() => partCategoryMaster.id, { onDelete: "set null" }),
    brandId: uuid().references(() => partBrandMaster.id, { onDelete: "set null" }),
    description: text(),
    unit: text().notNull().default("nos"),
    hsnCode: text(),
    taxRate: rateBp().notNull().default(1800),
    mrp: money(),
    /** Suggested selling price (GST extra); the garage's import starts from it. */
    sellingPrice: money(),
    isUniversal: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("inventory_master_number_uq").on(sql`upper(${t.partNumber})`),
    index("inventory_master_name_idx").on(t.name),
    index("inventory_master_category_idx").on(t.categoryId),
  ],
);

/** Models an Inventory Master item fits. Universal items have no rows here. */
export const inventoryMasterFit = pgTable(
  "inventory_master_fit",
  {
    itemId: uuid()
      .notNull()
      .references(() => inventoryMaster.id, { onDelete: "cascade" }),
    vehicleModelId: uuid()
      .notNull()
      .references(() => vehicleModel.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.vehicleModelId] }), index("inventory_master_fit_model_idx").on(t.vehicleModelId)],
);

// ---------- Insurers ----------

/** Insurance companies and their claim handlers (TPAs): CarVolf's shared list, for Body Shop claims and bills. */
export const insurer = pgTable(
  "insurer",
  {
    id: pk(),
    name: text().notNull().unique(),
    kind: text().notNull().default("insurer"), // insurer, tpa
    isActive: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [check("insurer_kind_known", sql`${t.kind} in ('insurer', 'tpa')`)],
);

/** An insurer's GST registration and billing address in one state: insurers register state by state. */
export const insurerOffice = pgTable(
  "insurer_office",
  {
    id: pk(),
    insurerId: uuid()
      .notNull()
      .references(() => insurer.id, { onDelete: "cascade" }),
    stateId: uuid()
      .notNull()
      .references(() => state.id, { onDelete: "restrict" }),
    gstin: text().notNull(),
    address: text(),
    ...timestamps,
  },
  (t) => [uniqueIndex("insurer_office_state_uq").on(t.insurerId, t.stateId)],
);
