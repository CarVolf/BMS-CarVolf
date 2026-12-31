import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  appointmentStatus,
  broughtByRelation,
  deliveryStatus,
  estimateStatus,
  followUpStatus,
  fuelLevel,
  gateVerifyMethod,
  idProofType,
  inspectionResult,
  inspectionStatus,
  inspectionType,
  jobSource,
  jobStage,
  lineKind,
  partAvailability,
  priority,
  qcResult,
  receiverRelation,
  rwrReason,
  rwrStage,
  taskStatus,
  workOrderSource,
  workOrderStatus,
} from "./enums";
import { idempotencyKey, money, pk, qty, rateBp, rowVersion, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { customer, vehicle } from "./crm";
import { customerLink } from "./customer-identity";
import { part } from "./inventory";
import { bay, branch, garage, garageService, staff } from "./tenancy";

/*
 * The service journey. One job = one customer visit = one Job ID (CVG001_0142).
 * Every document of the visit (inspection, estimate, job card, invoice, gate pass) points at it.
 */

const garageId = () =>
  uuid()
    .notNull()
    .references(() => garage.id, { onDelete: "cascade" });

export const job = pgTable(
  "job",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    /** The product line this job is for (JOB_PRODUCT_KEYS). A trigger checks the garage and branch use it. */
    productKey: text().notNull().default("garage"),
    jobNumber: text().notNull(), // CVG001_0142
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "restrict" }),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicle.id, { onDelete: "restrict" }),
    source: jobSource().notNull().default("walk_in"),
    stage: jobStage().notNull().default("checked_in"),
    complaint: text(),
    odometerIn: integer(),
    fuelIn: fuelLevel(),
    advisorStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    /*
     * Someone other than the owner brought the vehicle in. Recorded on the visit only: the owner
     * (vehicle.customer_id) and the billed customer (customer_id) stay as they are. A profile is
     * linked when the person is a customer; name and phone are always kept as typed.
     */
    broughtByCustomerId: uuid().references(() => customer.id, { onDelete: "set null" }),
    broughtByName: text(),
    /** E.164, like customer.phone. */
    broughtByPhone: text(),
    broughtByRelation: broughtByRelation(),
    /** The owner said this person may hand over and collect the vehicle. Null when not asked. */
    broughtByAuthorized: boolean(),
    /** Set when an RWR customer comes back and the visit is reopened in Check-In. */
    reopenedFromJobId: uuid(),
    checkedInAt: tstz().notNull().defaultNow(),
    closedAt: tstz(),
    /** Idempotency-Key of the API check-in that created it (§4.1). */
    idempotencyKey: idempotencyKey(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    check("job_product_key_check", sql`${t.productKey} in ('garage', 'detailing')`),
    uniqueIndex("job_garage_number_uq").on(t.garageId, t.jobNumber),
    // Workboard queries: open jobs per branch by stage.
    index("job_branch_stage_idx").on(t.garageId, t.branchId, t.stage, t.checkedInAt),
    index("job_vehicle_idx").on(t.vehicleId, t.checkedInAt),
    index("job_customer_idx").on(t.customerId, t.checkedInAt),
    uniqueIndex("job_garage_idempotency_uq").on(t.garageId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

/**
 * A visit booked ahead, by staff for a caller or by a customer in the CarVolf app. Who is coming and
 * the vehicle are kept as given, because a caller may not be a customer yet; the garage's own records
 * are linked when it knows them, at the latest when the vehicle arrives and the job opens.
 */
export const appointment = pgTable(
  "appointment",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    status: appointmentStatus().notNull().default("requested"),
    /** staff or customer_app. */
    bookedVia: text().notNull().default("staff"),
    customerLinkId: uuid().references(() => customerLink.id, { onDelete: "set null" }),
    customerId: uuid().references(() => customer.id, { onDelete: "restrict" }),
    vehicleId: uuid().references(() => vehicle.id, { onDelete: "restrict" }),
    contactName: text().notNull(),
    /** E.164, like customer.phone. */
    contactPhone: text().notNull(),
    registrationNo: text(),
    /** "Maruti Swift VXi", as given. */
    vehicleName: text(),
    /** Services picked from the garage's list, by name; empty when the problem is described instead. */
    services: text().array().notNull().default([]),
    problem: text(),
    /** What was asked for first. */
    requestedFor: tstz().notNull(),
    /** The time that stands now: the requested one until the garage confirms or moves it. */
    scheduledFor: tstz().notNull(),
    confirmedAt: tstz(),
    /** When it was declined, cancelled, checked in or marked a no-show, and why where one is given. */
    closedAt: tstz(),
    closedReason: text(),
    /** staff or customer, for a cancelled one. */
    closedBy: text(),
    /** For the garage only; never shown to the customer. */
    notes: text(),
    jobId: uuid().references(() => job.id, { onDelete: "set null" }),
    idempotencyKey: idempotencyKey(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    check("appointment_booked_via_check", sql`${t.bookedVia} in ('staff', 'customer_app')`),
    index("appointment_branch_status_idx").on(t.garageId, t.branchId, t.status, t.scheduledFor),
    index("appointment_link_idx").on(t.customerLinkId),
    index("appointment_customer_idx").on(t.customerId),
    index("appointment_vehicle_idx").on(t.vehicleId),
    // One visit comes from at most one appointment.
    uniqueIndex("appointment_job_uq").on(t.jobId).where(sql`${t.jobId} is not null`),
    uniqueIndex("appointment_garage_idempotency_uq").on(t.garageId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Append-only timeline for a job: stage changes, notes, files, messages sent. */
export const jobEvent = pgTable(
  "job_event",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    type: text().notNull(), // stage_changed, note, estimate_sent, part_pending, qc_failed…
    message: text(),
    data: jsonb().$type<Record<string, unknown>>(),
    /** internal (staff only) or customer (also shown in the customer app). Notes default to internal. */
    visibility: text().notNull().default("internal"),
    actorId: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    index("job_event_job_idx").on(t.jobId, t.createdAt),
    // "Ready since" on Delivery: the latest move to ready_for_delivery per job (one row per visit).
    index("job_event_ready_idx")
      .on(t.jobId, t.createdAt)
      .where(sql`${t.type} = 'stage_changed' and ${t.data} ->> 'to' = 'ready_for_delivery'`),
  ],
);

// ---------- Inspection ----------

export const inspection = pgTable(
  "inspection",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    number: text().notNull(), // CVG001_0218
    type: inspectionType().notNull().default("pre_service"),
    status: inspectionStatus().notNull().default("draft"),
    priority: priority().notNull().default("medium"),
    inspectorStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    notes: text(),
    completedAt: tstz(),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("inspection_garage_number_uq").on(t.garageId, t.number),
    index("inspection_job_idx").on(t.jobId),
    // Inspections list: drafts first, then newest (status asc, created_at desc, id asc).
    index("inspection_garage_status_created_idx").on(t.garageId, t.status, t.createdAt.desc().nullsFirst(), t.id),
  ],
);

export const inspectionItem = pgTable(
  "inspection_item",
  {
    id: pk(),
    inspectionId: uuid()
      .notNull()
      .references(() => inspection.id, { onDelete: "cascade" }),
    section: text().notNull(), // exterior, interior, engine_fluids, brakes, tyres_wheels, suspension_steering, electrical_lights, ac_hvac, custom
    component: text().notNull(),
    result: inspectionResult(),
    condition: text(), // scratched, dent, worn, leaking, low…
    action: text(), // polish, replace, top_up, repair, no_action…
    partId: uuid().references(() => part.id, { onDelete: "set null" }),
    remarks: text(),
    sortOrder: smallint().notNull().default(0),
  },
  (t) => [index("inspection_item_inspection_idx").on(t.inspectionId, t.sortOrder)],
);

// ---------- Estimate ----------

/** Editing a sent/approved estimate creates a new version; older versions stay for history. */
export const estimate = pgTable(
  "estimate",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    number: text().notNull(), // CVG001_0387
    version: smallint().notNull().default(1),
    isCurrent: boolean().notNull().default(true),
    status: estimateStatus().notNull().default("draft"),
    withGst: boolean().notNull().default(true),
    validUntil: tstz(),
    subtotal: money().notNull().default(0),
    discount: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    notes: text(),
    sentAt: tstz(),
    decidedAt: tstz(),
    rejectionReason: rwrReason(),
    /**
     * How the decision reached us: in_person, phone, customer_app or link. Null on decisions
     * recorded before this column existed.
     */
    decidedChannel: text(),
    /** Staff login that recorded the decision (in person, phone). */
    decidedByUserId: text().references(() => user.id, { onDelete: "set null" }),
    /** Customer account that decided in the customer app or by link (customer identity, W8). No FK until that table exists. */
    decidedByCustomerAccountId: text(),
    /** The version and total the customer saw when deciding; approval is refused if either has moved. */
    decidedVersion: smallint(),
    decidedTotal: money(),
    preparedBy: uuid().references(() => staff.id, { onDelete: "set null" }),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("estimate_garage_number_version_uq").on(t.garageId, t.number, t.version),
    uniqueIndex("estimate_job_current_uq").on(t.jobId).where(sql`${t.isCurrent}`),
    // Estimates list: current versions, newest first.
    index("estimate_garage_current_created_idx").on(t.garageId, t.createdAt, t.id).where(sql`${t.isCurrent}`),
  ],
);

/** Shared shape of a priced document line (estimate, job card, invoice). Amounts in paise. */
const pricedLine = () => ({
  kind: lineKind().notNull(),
  garageServiceId: uuid().references(() => garageService.id, { onDelete: "set null" }),
  partId: uuid().references(() => part.id, { onDelete: "set null" }),
  description: text().notNull(),
  hsnSac: text(),
  quantity: qty().notNull().default("1"),
  unit: text().notNull().default("nos"),
  unitPrice: money().notNull(),
  discount: money().notNull().default(0),
  taxRate: rateBp().notNull().default(0),
  taxableAmount: money().notNull(),
  taxAmount: money().notNull().default(0),
  total: money().notNull(),
  sortOrder: smallint().notNull().default(0),
});

export const estimateLine = pgTable(
  "estimate_line",
  {
    id: pk(),
    estimateId: uuid()
      .notNull()
      .references(() => estimate.id, { onDelete: "cascade" }),
    minutes: integer(),
    ...pricedLine(),
  },
  (t) => [index("estimate_line_estimate_idx").on(t.estimateId, t.sortOrder), index("estimate_line_part_idx").on(t.partId)],
);

// ---------- Job card (job card) ----------

export const workOrder = pgTable(
  "work_order",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    number: text().notNull(), // CVG001_0214 (older: WO-2026-0214)
    source: workOrderSource().notNull().default("manual"),
    sourceInspectionId: uuid().references(() => inspection.id, { onDelete: "set null" }),
    sourceEstimateId: uuid().references(() => estimate.id, { onDelete: "set null" }),
    status: workOrderStatus().notNull().default("received"),
    bayId: uuid().references(() => bay.id, { onDelete: "set null" }),
    engineerStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    instructions: text(),
    startedAt: tstz(),
    expectedDeliveryAt: tstz(),
    completedAt: tstz(),
    /** Completed job cards lock; reopening increments this and unlocks services/parts. */
    isLocked: boolean().notNull().default(false),
    reopenCount: smallint().notNull().default(0),
    estimatedTotal: money().notNull().default(0),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("work_order_garage_number_uq").on(t.garageId, t.number),
    index("work_order_job_idx").on(t.jobId),
    index("work_order_garage_status_idx").on(t.garageId, t.status, t.expectedDeliveryAt),
    index("work_order_engineer_idx").on(t.engineerStaffId, t.status),
    // Job cards list (All tab): newest first.
    index("work_order_garage_created_idx").on(t.garageId, t.createdAt, t.id),
    // Completed today (job card stats), engineer performance by QC-pass date.
    index("work_order_garage_completed_idx").on(t.garageId, t.completedAt).where(sql`${t.completedAt} is not null`),
  ],
);

export const workOrderTask = pgTable(
  "work_order_task",
  {
    id: pk(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrder.id, { onDelete: "cascade" }),
    title: text().notNull(), // "Replace · Front brake pads"
    action: text(),
    status: taskStatus().notNull().default("pending"),
    assigneeStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    sourceInspectionItemId: uuid().references(() => inspectionItem.id, { onDelete: "set null" }),
    estimatedMinutes: integer(),
    completedAt: tstz(),
    sortOrder: smallint().notNull().default(0),
  },
  (t) => [index("work_order_task_wo_idx").on(t.workOrderId, t.sortOrder)],
);

export const workOrderLine = pgTable(
  "work_order_line",
  {
    id: pk(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrder.id, { onDelete: "cascade" }),
    /** Parts only: reserved on add, issued when fitted (stock_movement used_in_service). */
    availability: partAvailability(),
    /** Parts only: how much of `quantity` is held in stock_level.reserved. Less than quantity → pending. */
    reservedQuantity: qty().notNull().default("0"),
    /** Parts only: covered by warranty, so the customer pays nothing (unit price 0). Stock moves as usual. */
    underWarranty: boolean().notNull().default(false),
    ...pricedLine(),
  },
  (t) => [
    index("work_order_line_wo_idx").on(t.workOrderId, t.sortOrder),
    index("work_order_line_part_idx").on(t.partId),
    check("wo_line_reserved_range", sql`${t.reservedQuantity} >= 0 and ${t.reservedQuantity} <= ${t.quantity}`),
  ],
);

/** Work recommended but not done this visit; feeds follow-ups and the next estimate. */
export const workOrderRecommendation = pgTable(
  "work_order_recommendation",
  {
    id: pk(),
    garageId: garageId(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrder.id, { onDelete: "cascade" }),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicle.id, { onDelete: "cascade" }),
    text: text().notNull(),
    priority: priority().notNull().default("medium"),
    dueKm: integer(),
    dueDate: tstz(),
    resolvedJobId: uuid(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("wo_recommendation_vehicle_idx").on(t.vehicleId, t.resolvedJobId)],
);

/**
 * A point an engineer records on the job card, usually from a phone by scanning the job card's
 * QR: what was checked, its condition, and a photo of the defective part.
 */
export const workOrderInspectionPoint = pgTable(
  "work_order_inspection_point",
  {
    id: pk(),
    garageId: garageId(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrder.id, { onDelete: "cascade" }),
    title: text().notNull(),
    result: inspectionResult().notNull(),
    note: text(),
    /** Public image URL from src/server/storage.ts. */
    photoUrl: text(),
    /** before / after: a photo of the car's condition, not something checked (features/job-sheets/photos.ts). */
    phase: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [check("wo_inspection_point_phase_check", sql`${t.phase} in ('before', 'after')`), index("wo_inspection_point_wo_idx").on(t.workOrderId, t.createdAt)],
);

/**
 * A customer's rating of one completed visit, from the link or QR the garage shares. The token
 * is the link (no login); the customer confirms the last 4 digits of their mobile before the one
 * rating for the visit is saved.
 */
export const jobRating = pgTable(
  "job_rating",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .unique()
      .references(() => job.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    /** 1 to 5; null until the customer rates. */
    serviceRating: smallint(),
    garageRating: smallint(),
    comment: text(),
    submittedAt: tstz(),
    /**
     * When the shared link stops taking a rating: 1 day after it was shared (re-sharing an expired or
     * locked link issues a new token). Null on links made before 3 Dec 2026, which count as expired.
     */
    expiresAt: tstz(),
    /** Wrong mobile-number answers on this link; it locks at 10 (src/features/ratings/service.ts). */
    wrongAttempts: smallint().notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("job_rating_garage_submitted_idx").on(t.garageId, t.submittedAt),
    check("job_rating_service_range", sql`${t.serviceRating} is null or ${t.serviceRating} between 1 and 5`),
    check("job_rating_garage_range", sql`${t.garageRating} is null or ${t.garageRating} between 1 and 5`),
  ],
);

// ---------- Quality control ----------

export const qcCheck = pgTable(
  "qc_check",
  {
    id: pk(),
    garageId: garageId(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrder.id, { onDelete: "cascade" }),
    attempt: smallint().notNull().default(1),
    result: qcResult(),
    score: smallint(), // 0–100
    inspectorStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    notes: text(),
    checkedAt: tstz(),
    ...timestamps,
  },
  (t) => [uniqueIndex("qc_check_wo_attempt_uq").on(t.workOrderId, t.attempt), index("qc_check_garage_idx").on(t.garageId, t.checkedAt)],
);

export const qcCheckItem = pgTable(
  "qc_check_item",
  {
    id: pk(),
    qcCheckId: uuid()
      .notNull()
      .references(() => qcCheck.id, { onDelete: "cascade" }),
    section: text().notNull(), // engine_mechanical, brakes_suspension…
    item: text().notNull(),
    passed: boolean(),
    remarks: text(),
    sortOrder: smallint().notNull().default(0),
  },
  (t) => [index("qc_check_item_check_idx").on(t.qcCheckId)],
);

// ---------- Delivery and gate pass ----------

export const delivery = pgTable(
  "delivery",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .unique()
      .references(() => job.id, { onDelete: "cascade" }),
    status: deliveryStatus().notNull().default("ready"),
    /** Handover checklist: payment_cleared, qc_passed, washed, belongings_returned, old_parts_returned, keys_documents. */
    checklist: jsonb().$type<Record<string, boolean>>().notNull().default({}),
    deliveredAt: tstz(),
    deliveredBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("delivery_garage_status_idx").on(t.garageId, t.status)],
);

export const gatePass = pgTable(
  "gate_pass",
  {
    id: pk(),
    garageId: garageId(),
    deliveryId: uuid()
      .notNull()
      .references(() => delivery.id, { onDelete: "cascade" }),
    number: text().notNull(), // CVG001_0077
    receiverName: text().notNull(),
    receiverPhone: text().notNull(),
    relation: receiverRelation().notNull().default("owner"),
    /** Optional: the ID the receiver showed, if any. */
    idProofType: idProofType(),
    /** Last 4 characters only. Full Aadhaar/PAN numbers are never stored. */
    idProofLast4: text(),
    odometerOut: integer(),
    fuelOut: fuelLevel(),
    remarks: text(),
    /** Scan token printed as QR on the 4×6 pass. */
    scanToken: text().notNull(),
    /** Hash of the 6-digit OTP handed to the receiver at issue; plaintext is never stored. */
    otpHash: text().notNull(),
    otpExpiresAt: tstz().notNull(),
    otpAttempts: smallint().notNull().default(0),
    verifiedAt: tstz(),
    verifiedMethod: gateVerifyMethod(),
    verifiedBy: text().references(() => user.id, { onDelete: "set null" }),
    revokedAt: tstz(),
    issuedBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("gate_pass_garage_number_uq").on(t.garageId, t.number),
    uniqueIndex("gate_pass_scan_token_uq").on(t.scanToken),
    index("gate_pass_delivery_idx").on(t.deliveryId),
  ],
);

// ---------- Return without repair ----------

export const rwrCase = pgTable(
  "rwr_case",
  {
    id: pk(),
    garageId: garageId(),
    jobId: uuid()
      .notNull()
      .unique()
      .references(() => job.id, { onDelete: "cascade" }),
    stage: rwrStage().notNull(),
    reason: rwrReason().notNull(),
    reasonNote: text(),
    followUpStatus: followUpStatus().notNull().default("not_contacted"),
    followUpNotes: text(),
    followUpAt: tstz(),
    handedBackAt: tstz(),
    returnedJobId: uuid(),
    raisedBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("rwr_case_garage_reason_idx").on(t.garageId, t.reason, t.createdAt),
    index("rwr_case_garage_follow_idx").on(t.garageId, t.followUpStatus),
  ],
);
