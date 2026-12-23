import { sql } from "drizzle-orm";
import { bigint, index, integer, jsonb, pgTable, primaryKey, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { pk, tstz } from "./_columns";
import { device, user } from "./auth";
import { garage } from "./tenancy";

/*
 * Cross-cutting tables: numbering, files, audit trail, in-app notifications.
 */

/**
 * Gap-free document counters. Allocate inside the business transaction with
 *   UPDATE document_sequence SET next_value = next_value + 1
 *   WHERE garage_id = $1 AND kind = $2 AND period = $3 RETURNING next_value - 1
 * (insert the row on first use). The row lock serialises concurrent issuers and a
 * rolled-back transaction gives its number back, which GST invoice series require.
 * period: "" for lifetime series (Job ID), "2026-27" for financial-year series.
 */
export const documentSequence = pgTable(
  "document_sequence",
  {
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    kind: text().notNull(), // job, inspection, estimate, work_order, invoice, payment_memo, receipt, gate_pass, purchase_order, stock_count, supplier_return, supplier_bill, supplier_payment, claim, stock_transfer, customer, employee
    period: text().notNull().default(""),
    nextValue: bigint({ mode: "number" }).notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.garageId, t.kind, t.period] })],
);

/** Files in object storage (S3/R2). Rows hold metadata only, never file bytes. */
export const attachment = pgTable(
  "attachment",
  {
    id: pk(),
    garageId: uuid().references(() => garage.id, { onDelete: "cascade" }), // null = platform asset
    ownerType: text().notNull(), // inspection_item, job, vehicle, customer, staff, supplier, garage
    ownerId: uuid().notNull(),
    purpose: text(), // photo, document, logo, signature, invoice_pdf
    storageKey: text().notNull().unique(),
    fileName: text().notNull(),
    contentType: text().notNull(),
    sizeBytes: integer().notNull(),
    uploadedBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [index("attachment_owner_idx").on(t.ownerType, t.ownerId)],
);

/**
 * Who did what, with before/after values. Append-only; written by the DAL for create,
 * update, approve, void, delete and export on audited entities. Partition by month
 * (created_at) once volume warrants it.
 */
export const activityLog = pgTable(
  "activity_log",
  {
    id: pk(),
    garageId: uuid().references(() => garage.id, { onDelete: "cascade" }), // null = platform action
    actorId: text().references(() => user.id, { onDelete: "set null" }),
    actorLabel: text(), // name/role snapshot
    action: text().notNull(), // create, update, delete, approve, void, export, login, impersonate…
    entityType: text().notNull(),
    entityId: text(),
    summary: text(),
    before: jsonb(),
    after: jsonb(),
    ip: text(),
    userAgent: text(),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    index("activity_log_garage_created_idx").on(t.garageId, t.createdAt),
    index("activity_log_entity_idx").on(t.entityType, t.entityId, t.createdAt),
  ],
);

export const notification = pgTable(
  "notification",
  {
    id: pk(),
    garageId: uuid()
      .notNull()
      .references(() => garage.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text().notNull(), // vehicle_checked_in, sent_to_qc, invoice_raised, payment_received, low_stock…
    severity: text().notNull().default("info"), // info, warning, critical
    title: text().notNull(),
    body: text(),
    entityType: text(),
    entityId: uuid(),
    readAt: tstz(),
    resolvedAt: tstz(),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    index("notification_user_unread_idx").on(t.userId, t.readAt, t.createdAt),
    // The bell feed: one person's latest items in a garage.
    index("notification_user_garage_created_idx").on(t.userId, t.garageId, t.createdAt, t.id),
  ],
);

/**
 * Authentication and session events for both apps (G6, docs/security/rbac-permission-matrix.md):
 * sign-in and its failures, sign-out, revoked sessions, password changes. Written by each app's
 * src/server/auth/security-events.ts. Never holds passwords, tokens, cookies or raw email
 * addresses: an attempt on an unknown address keeps only a hash, and the IP is cut to its network
 * (/24 for IPv4, /48 for IPv6). Kept apart from activity_log, which is per garage and shown in-app.
 */
export const securityEvent = pgTable(
  "security_event",
  {
    id: pk(),
    /** sign_in, sign_in_failed, sign_in_refused, sign_in_throttled, sign_out, session_revoked, password_changed */
    event: text().notNull(),
    /** garage, console or local: the app it happened in. */
    app: text().notNull(),
    userId: text().references(() => user.id, { onDelete: "set null" }),
    /** Who caused it when it wasn't the person themselves (an admin revoking sessions). */
    actorId: text().references(() => user.id, { onDelete: "set null" }),
    /** Hash of the email typed, for attempts that matched no account. */
    emailHash: text(),
    ipPrefix: text(),
    userAgent: text(),
    /** Small, non-secret facts: reason, sessions ended, refusal kind. */
    detail: jsonb().$type<Record<string, unknown>>(),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    index("security_event_user_created_idx").on(t.userId, t.createdAt),
    index("security_event_created_idx").on(t.createdAt),
  ],
);

/**
 * Idempotency-Key ledger for /api/v1 (docs/architecture/api-platform-database.md §4.1). A request
 * claims (principal, principal_id, key) with INSERT … ON CONFLICT DO NOTHING; a repeat with the same
 * body replays the stored response, a different body is refused (422), and a claim still in
 * progress answers 409 until its lease runs out. 5xx results delete the row so a retry runs again.
 * The response is the API DTO, never a table row or a token. Purged daily once past expires_at.
 */
export const apiIdempotency = pgTable(
  "api_idempotency",
  {
    id: pk(),
    /** Null only for customer calls that aren't tied to one garage. */
    garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
    /** staff or customer: whose key space this is. */
    principal: text().notNull(),
    /** user.id for staff; the customer account id for customers. */
    principalId: text().notNull(),
    key: text().notNull(),
    method: text().notNull(),
    /** The route pattern (/api/v1/check-ins), never the raw URL. */
    route: text().notNull(),
    /** sha256 of the canonical request body. */
    requestHash: text().notNull(),
    /** in_progress or completed. */
    state: text().notNull().default("in_progress"),
    lockedUntil: tstz().notNull(),
    responseStatus: smallint(),
    responseBody: jsonb(),
    resourceType: text(),
    resourceId: uuid(),
    createdAt: tstz().notNull().defaultNow(),
    expiresAt: tstz().notNull(),
  },
  (t) => [
    uniqueIndex("api_idempotency_principal_key_uq").on(t.principal, t.principalId, t.key),
    index("api_idempotency_expires_idx").on(t.expiresAt),
  ],
);

/**
 * Transactional outbox (docs/architecture/api-platform-database.md §4.4). Written with emit(tx, …)
 * inside the same transaction as the business change, so an event exists if and only if the change
 * committed. A drain claims pending rows with FOR UPDATE SKIP LOCKED in id order, fans them out to
 * push and realtime, then sets published_at; failures back off available_at. Delivery is at least
 * once: consumers dedupe by id (UUIDv7, so it also serves as the SSE Last-Event-ID). The payload
 * holds IDs and states only, never personal data: clients re-fetch through the API, where
 * permissions are checked. Published rows are deleted after 7 days.
 */
export const outboxEvent = pgTable(
  "outbox_event",
  {
    id: pk(),
    /** Null for platform events that belong to no garage. */
    garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
    /** job, work_order, estimate, invoice, payment, stock … */
    aggregateType: text().notNull(),
    aggregateId: uuid().notNull(),
    /** job.stage_changed, estimate.sent, invoice.issued … */
    type: text().notNull(),
    schemaVersion: smallint().notNull().default(1),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    actorId: text(),
    requestId: text(),
    occurredAt: tstz().notNull().defaultNow(),
    availableAt: tstz().notNull().defaultNow(),
    attempts: smallint().notNull().default(0),
    lockedUntil: tstz(),
    lastError: text(),
    publishedAt: tstz(),
  },
  (t) => [
    index("outbox_event_pending_idx").on(t.availableAt, t.id).where(sql`${t.publishedAt} is null`),
    index("outbox_event_garage_aggregate_idx").on(t.garageId, t.aggregateType, t.aggregateId, t.id),
    index("outbox_event_published_idx").on(t.publishedAt).where(sql`${t.publishedAt} is not null`),
  ],
);

/**
 * One push attempt to one device (§4.5). Unique per (event, device) so a redelivered outbox event
 * never pushes twice. token_invalid clears device.push_token. Push bodies carry a title and an
 * entity id only, never amounts or phone numbers. Kept 30 days.
 */
export const pushDelivery = pgTable(
  "push_delivery",
  {
    id: pk(),
    garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
    notificationId: uuid().references(() => notification.id, { onDelete: "cascade" }),
    outboxEventId: uuid().references(() => outboxEvent.id, { onDelete: "set null" }),
    deviceId: uuid()
      .notNull()
      .references(() => device.id, { onDelete: "cascade" }),
    /** queued, sent, failed or token_invalid. */
    status: text().notNull().default("queued"),
    providerMessageId: text(),
    error: text(),
    attempts: smallint().notNull().default(0),
    sentAt: tstz(),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_delivery_event_device_uq").on(t.outboxEventId, t.deviceId).where(sql`${t.outboxEventId} is not null`),
    index("push_delivery_device_created_idx").on(t.deviceId, t.createdAt),
    index("push_delivery_created_idx").on(t.createdAt),
  ],
);
