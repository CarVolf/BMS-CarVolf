# API platform: database design

Status: proposal, 8 Dec 2026. It implements the database side of the central API platform brief (W1–W8). Each part is marked with the workstream and the approval it waits on.

Migration steps 1–4 (§8) are in the schema as `0036_api_idempotency` through `0039_outbox_and_push`. Nothing writes to those tables or columns yet. Everything from step 5 on is still a proposal.

## 1. Principles

- **One database stays.** Neon Postgres keeps one schema and one migration history in `packages/database` (brief C1). Tenancy remains a `garage_id` column. No new databases, no Redis as a store of record, no MongoDB or Cassandra.
- **Every change is additive.** New tables, new nullable columns, and new columns with a constant default (on Postgres 11+ these are a metadata change with no rewrite). Nothing is dropped, renamed or narrowed.
- **Same conventions as today** (`src/schema/_columns.ts`): `pk()` UUIDv7, snake_case columns, `money()` in paise, `tstz()`, `timestamps`, and `garage_id` first in every composite index.
- **Better Auth tables keep Better Auth's shape**: `text` IDs and the field names it expects.
- **No secrets in clear text.** Tokens are stored as SHA-256 hashes, gateway payloads are redacted, and push tokens are treated as personal data.
- **Postgres is the source of truth.** Outbox, idempotency and realtime cursors all live here. Redis, if it is added later, only carries transient fan-out.

## 2. What already exists and is reused

| Need | Existing table | Change |
|---|---|---|
| Staff identity and sessions | `user`, `session` (`app` column), `account`, `verification`, `two_factor` | `session` gains `device_id` (§4.2) |
| Rate limits | `rate_limit` | None. New keys only (`app:mobile:*`, `app:otp:*`). |
| Job notes and timeline | `job_event` (`type = 'note'`) | Add `visibility` (§4.6) |
| In-app notifications | `notification` | None. Push deliveries are tracked separately (§4.5). |
| Audit | `activity_log`, `security_event` | New `security_event.event` values: `refresh_reuse`, `device_revoked`, `otp_*` |
| Recorded payments | `payment`, `payment_allocation` | Add `idempotency_key` (§4.1). The gateway gets its own tables (§4.8). |
| Files | `attachment` + Vercel Blob | None |

## 3. New tables at a glance

| Table | Workstream | Tenant column | Waits on |
|---|---|---|---|
| `api_idempotency` | W1 | `garage_id` (nullable for customer calls with no garage) | Plan approval |
| `device` | W3/W4 | none (per user) | Plan approval |
| `refresh_token` | W4 | none | C5: only if Better Auth can't rotate refresh tokens and detect reuse itself |
| `jwks` | W4 | none | C5: only if Better Auth's `jwt` plugin is used |
| `outbox_event` | W6 | `garage_id` (nullable for platform events) | C9 transport choice |
| `push_delivery` | W6 | `garage_id` | FCM/APNs accounts |
| `customer_account`, `customer_session`, `customer_auth_account`, `customer_verification` | W8 | none (cross-garage identity) | C6 |
| `customer_link` | W8 | `garage_id` | C6 |
| `payment_intent`, `payment_webhook_event` | W8 | `garage_id` | C6: gateway and money-flow decision |

## 4. Table designs

The Drizzle sketches below follow the repo style. Final code goes in `src/schema/*.ts`, followed by `pnpm db:generate`.

### 4.1 Idempotency (W1) — `system.ts`

```ts
export const apiIdempotency = pgTable("api_idempotency", {
  id: pk(),
  garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
  principal: text().notNull(),          // "staff" | "customer"
  principalId: text().notNull(),        // user.id or customer_account.id
  key: text().notNull(),                // Idempotency-Key header (UUID, ≤ 64 chars)
  method: text().notNull(),
  route: text().notNull(),              // route pattern, never the raw URL
  requestHash: text().notNull(),        // sha256 of canonical JSON body
  state: text().notNull().default("in_progress"), // in_progress | completed
  lockedUntil: tstz().notNull(),        // lease for in_progress
  responseStatus: smallint(),
  responseBody: jsonb(),                // the API DTO, already free of secrets
  resourceType: text(), resourceId: uuid(),
  createdAt: tstz().notNull().defaultNow(),
  expiresAt: tstz().notNull(),          // createdAt + 24 h
}, (t) => [
  uniqueIndex("api_idem_principal_key_uq").on(t.principal, t.principalId, t.key),
  index("api_idem_expires_idx").on(t.expiresAt),
]);
```

How a request uses it:

1. `INSERT … ON CONFLICT DO NOTHING` claims the key.
2. If the key already exists:
   - a different `request_hash` → `422 idempotency_key_reused`
   - `in_progress` with a live lease → `409 request_in_progress`
   - `completed` → replay the stored status and body
3. Run the action, then store the result. Results with 2xx and 4xx statuses are stored. On a 5xx or a thrown error, the row is deleted so a retry runs again.

**Crash gap.** If the process dies after the business commit but before the row is completed, the lease expires and the retry runs the action again. For the operations where a duplicate costs money or stock, a second guard sits on the business row itself:

- `payment.idempotency_key text` (nullable), with a partial unique index on `(garage_id, idempotency_key) WHERE idempotency_key IS NOT NULL`. The action writes the key inside its own transaction, so a duplicate fails on the constraint and the API replays the existing row.
- The same column and index go on `job` (check-in), `purchase_order` and `invoice`.
- Stock is covered through the document that moves it. Every `stock_movement` belongs to a job card line or a purchase order, which already carries the key.

Rows are purged daily by cron once `expires_at < now()`.

### 4.2 Devices and sessions (W3/W4) — `auth.ts`

```ts
export const device = pgTable("device", {
  id: pk(),
  principal: text().notNull(),          // "staff" | "customer"
  principalId: text().notNull(),
  app: text().notNull(),                // "garage" (staff app) | "customer"
  installId: text().notNull(),          // random UUID the app keeps in Keystore/Keychain
  platform: text().notNull(),           // "android" | "ios"
  model: text(), osVersion: text(), appVersion: text(),
  pushProvider: text(),                 // "fcm" | "apns"
  pushToken: text(),                    // cleared on sign-out and revoke
  pushTokenUpdatedAt: tstz(),
  lastSeenAt: tstz(), lastIpPrefix: text(),   // /24 or /48, as security_event
  revokedAt: tstz(), revokedBy: text(),
  ...timestamps,
}, (t) => [
  uniqueIndex("device_principal_install_uq").on(t.principal, t.principalId, t.installId),
  uniqueIndex("device_push_token_uq").on(t.pushToken).where(sql`${t.pushToken} is not null`),
]);
```

- `session.device_id text` (nullable) is added through Better Auth `session.additionalFields`. "Sign out this device" deletes the device's sessions and clears its push token.
- The unique `push_token` index means that when one phone is used by two staff in turn, it is registered only to the latest sign-in, so pushes never go to the previous person.

### 4.3 Token rotation (W4, conditional on C5)

Check the installed Better Auth first. If its `jwt` plugin gives short-lived access tokens, it needs its own `jwks` table: generate it from the plugin's schema, and keep the private key encrypted with the app's secret. The rotation table below is only needed if Better Auth can't rotate refresh tokens and detect reuse itself:

```ts
export const refreshToken = pgTable("refresh_token", {
  id: pk(),
  sessionId: text().notNull().references(() => session.id, { onDelete: "cascade" }),
  familyId: uuid().notNull(),           // first token of the chain
  parentId: uuid(),
  tokenHash: text().notNull(),          // sha256; the raw token is never stored
  expiresAt: tstz().notNull(),
  usedAt: tstz(),                       // set when rotated
  revokedAt: tstz(), revokeReason: text(),  // reuse | sign_out | admin | expired
  createdAt: tstz().notNull().defaultNow(),
}, (t) => [
  uniqueIndex("refresh_token_hash_uq").on(t.tokenHash),
  index("refresh_token_family_idx").on(t.familyId),
]);
```

Rotation runs in one transaction:

1. `SELECT … FOR UPDATE` on the presented hash.
2. If the token is unused, set `used_at` and insert the child token.
3. If it was already used, that is reuse: revoke the whole family, delete the session, and write `security_event('refresh_reuse')`.

### 4.4 Transactional outbox (W6) — `system.ts`

```ts
export const outboxEvent = pgTable("outbox_event", {
  id: pk(),                             // UUIDv7: time-ordered, doubles as SSE Last-Event-ID
  garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
  aggregateType: text().notNull(),      // job | work_order | estimate | invoice | payment | stock
  aggregateId: uuid().notNull(),
  type: text().notNull(),               // job.stage_changed, estimate.sent, invoice.issued …
  schemaVersion: smallint().notNull().default(1),
  payload: jsonb().$type<Record<string, unknown>>().notNull(), // IDs and states only, no personal data
  actorId: text(), requestId: text(),
  occurredAt: tstz().notNull().defaultNow(),
  availableAt: tstz().notNull().defaultNow(),  // backoff for retries
  attempts: smallint().notNull().default(0),
  lockedUntil: tstz(), lastError: text(),
  publishedAt: tstz(),
}, (t) => [
  index("outbox_pending_idx").on(t.availableAt).where(sql`${t.publishedAt} is null`),
  index("outbox_garage_aggregate_idx").on(t.garageId, t.aggregateType, t.aggregateId, t.id),
]);
```

- **Writing:** a helper `emit(tx, event)` is called inside the same transaction as the business change, next to `logActivity`.
- **Draining:** Vercel Cron, or a trigger after commit, runs `SELECT … WHERE published_at IS NULL AND available_at <= now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`. It fans each event out to push and realtime, then sets `published_at`. On failure it increments `attempts`, backs off `available_at`, and stops after 10 attempts with an alert.
- **Delivery:** at least once. Consumers dedupe by `id`.
- **Payload:** IDs and states only. Clients re-fetch details through the authenticated API, so permissions are always checked when the data is read.
- **Retention:** published rows are deleted after 7 days.
- **Resync after reconnect:** `?since=<event id>` reads job state from `job_event`, whose `id` is already UUIDv7. No extra table is needed.

### 4.5 Push deliveries (W6) — `system.ts`

```ts
export const pushDelivery = pgTable("push_delivery", {
  id: pk(),
  garageId: uuid().references(() => garage.id, { onDelete: "cascade" }),
  notificationId: uuid().references(() => notification.id, { onDelete: "cascade" }),
  outboxEventId: uuid(),
  deviceId: uuid().notNull().references(() => device.id, { onDelete: "cascade" }),
  status: text().notNull(),             // queued | sent | failed | token_invalid
  providerMessageId: text(), error: text(), attempts: smallint().notNull().default(0),
  sentAt: tstz(), createdAt: tstz().notNull().defaultNow(),
}, (t) => [
  uniqueIndex("push_delivery_event_device_uq").on(t.outboxEventId, t.deviceId),
]);
```

When FCM or APNs reports `token_invalid`, the device's `push_token` is cleared. Push bodies carry a title and an entity ID only, never amounts or phone numbers. Rows are kept for 30 days.

### 4.6 Changes to existing service tables

| Table | Column | Why |
|---|---|---|
| `job_event` | `visibility text not null default 'internal'` (`internal` / `customer`) | Job notes from the staff app. The customer app sees only `customer` events, so internal notes are never exposed. |
| `job`, `work_order`, `inspection`, `estimate`, `invoice`, `customer`, `vehicle`, `purchase_order` | `row_version integer not null default 0` | Optimistic concurrency (`If-Match` / `ETag`). Updates add `WHERE row_version = $n` and increment it, and a stale version returns `409 conflict`. Named `row_version` because `estimate.version` already means the document version. `updated_at` isn't used: `defaultNow()` stores microseconds but JS Dates hold milliseconds, so ETags built from it would not match. |
| `estimate` | `decided_channel text` (`in_person` / `phone` / `customer_app` / `link`), `decided_by_user_id text`, `decided_by_customer_account_id text`, `decided_version smallint`, `decided_total bigint` | Records who approved, how, and exactly which version and total the customer saw. Approval is refused if the estimate is no longer current or the total differs. |
| `payment`, `job`, `purchase_order`, `invoice` | `idempotency_key text` + partial unique index | §4.1 |

All are additive with constant defaults or nullable. Existing rows get `row_version = 0` and `visibility = 'internal'`, which matches today's behaviour.

### 4.7 Customer identity (W8, blocked on C6) — new `customer-identity.ts`

**Decision: keep it separate from staff identity.** Run a second Better Auth instance whose core tables are renamed through `modelName`: `customer_account`, `customer_session`, `customer_auth_account`, `customer_verification`. Tested against Better Auth 1.7.22 on 31 Dec 2026; see [customer-app.md](customer-app.md), which also changes the rules below: a customer may request a link, only the garage grants it, and since 31 Dec 2026 customers are known by a verified email, not a mobile number. The schema as built is `packages/database/src/schema/customer-identity.ts`. Because customer sessions are a different table, a customer token can never resolve to a staff `user`, staff route guards never see a customer, and the separation between staff and customer permissions is structural, not a code path someone might forget.

The rejected alternative was customers as rows in `user` with `session.app = 'customer'`. Staff guards, `admitOrRefuse` and console queries all read `user`, so one missing check would mix the two populations.

```ts
export const customerAccount = pgTable("customer_account", {
  id: text().primaryKey(),
  name: text().notNull(),
  phoneNumber: text().notNull().unique(),      // E.164, verified by OTP
  phoneNumberVerified: boolean().notNull().default(false),
  email: text(),                                // optional; Better Auth may require a value (verify)
  emailVerified: boolean().notNull().default(false),
  image: text(),
  ...timestamps,
});
// customer_session / customer_auth_account / customer_verification: Better Auth's shapes, plus device_id on the session.

export const customerLink = pgTable("customer_link", {
  id: pk(),
  customerAccountId: text().notNull().references(() => customerAccount.id, { onDelete: "cascade" }),
  garageId: uuid().notNull().references(() => garage.id, { onDelete: "cascade" }),
  customerId: uuid().notNull().references(() => customer.id, { onDelete: "cascade" }),
  linkedVia: text().notNull(),                  // garage_invite | document_link
  linkedAt: tstz().notNull().defaultNow(),
  linkedBy: text(),                             // staff user who sent the invite
  revokedAt: tstz(),
}, (t) => [
  uniqueIndex("customer_link_live_uq").on(t.garageId, t.customerId).where(sql`${t.revokedAt} is null`),
  index("customer_link_account_idx").on(t.customerAccountId),
]);
```

Ownership rules, all resolved on the server from the session:

- **Linking is done by the garage, never by phone number alone.** Indian mobile numbers are recycled, and `customer.phone` duplicates are allowed for shared family numbers. A link is created only from a garage invite or a signed estimate or invoice link sent to that customer.
- **Visits:** a customer sees jobs where `job.customer_id` is a linked customer, not every job on a vehicle. A vehicle's previous owner never sees the new owner's visits, and the new owner never sees the old ones, because `job.customer_id` is a snapshot of who brought the car in.
- **Vehicles:** a customer sees vehicles where `vehicle.customer_id` is linked, meaning the current owner.
- **Revoking:** setting `revoked_at` on the link immediately hides that garage's data.

### 4.8 Online payments (W8, blocked on the gateway decision)

```ts
export const paymentIntent = pgTable("payment_intent", {
  id: pk(),
  garageId: garageId(), branchId: uuid().notNull(),
  invoiceId: uuid().notNull().references(() => invoice.id, { onDelete: "restrict" }),
  customerId: uuid().notNull(), customerAccountId: text(),
  provider: text().notNull(), providerOrderId: text().notNull(),
  amount: money().notNull(), currency: text().notNull().default("INR"),
  status: text().notNull(),       // created | authorized | captured | failed | expired | refunded
  idempotencyKey: text().notNull(),
  paymentId: uuid().references(() => payment.id), // set on capture: the existing payment row
  ...timestamps,
}, (t) => [
  uniqueIndex("payment_intent_provider_order_uq").on(t.provider, t.providerOrderId),
  uniqueIndex("payment_intent_garage_idem_uq").on(t.garageId, t.idempotencyKey),
  check("payment_intent_amount_positive", sql`${t.amount} > 0`),
]);

export const paymentWebhookEvent = pgTable("payment_webhook_event", {
  id: pk(),
  provider: text().notNull(), providerEventId: text().notNull(),
  signatureVerified: boolean().notNull(),
  payload: jsonb().notNull(),     // redacted: no card, VPA or bank details
  receivedAt: tstz().notNull().defaultNow(), processedAt: tstz(), error: text(),
}, (t) => [uniqueIndex("payment_webhook_provider_event_uq").on(t.provider, t.providerEventId)]);
```

- The amount always comes from the invoice balance on the server, never from the client.
- Capture is confirmed only by a verified webhook or a server-side status fetch. That is the moment the `payment` and `payment_allocation` rows are created, in one transaction, and an outbox event is emitted.
- **Business decision needed:** whether each garage has its own gateway account (for example linked or sub-merchant accounts), or CarVolf collects on the garages' behalf. Collecting on their behalf can fall under RBI's payment aggregator rules. Decide this before any build.

## 5. Row Level Security (W5)

The order is fixed by `database-security.md`: the runtime role `carvolf_app` first, then RLS. The app uses `node-postgres` against Neon's pooled URL in transaction mode. Session-level `SET` doesn't survive between transactions in that mode; `set_config(…, true)` (`SET LOCAL`) inside the transaction does. **Check this on a Neon branch before building on it.**

### 5.1 Roles

| Role | Used by | RLS |
|---|---|---|
| `neondb_owner` | Migrations only (`DATABASE_URL`, direct endpoint) | Owner. `FORCE` makes it subject to RLS as well, so migrations that touch data must run as owner with RLS awareness. |
| `carvolf_app` | Garage app and `/api/v1` (`DATABASE_APP_URL`) | Tenant policies |
| `carvolf_console` (new) | VolfConsole Vercel project | Platform policy (`USING (true)`). Cross-garage by design, and the separate Vercel project is what keeps it separate. |
| `carvolf_worker` (new) | Cron, outbox drain, photo archive | Policies only on the tables it needs: `outbox_event`, `push_delivery`, `device`, `notification`, `attachment` |

### 5.2 Policies

```sql
-- per garage-owned table T
ALTER TABLE T ENABLE ROW LEVEL SECURITY;
ALTER TABLE T FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON T TO carvolf_app
  USING (garage_id = nullif(current_setting('app.garage_id', true), '')::uuid)
  WITH CHECK (garage_id = nullif(current_setting('app.garage_id', true), '')::uuid);
CREATE POLICY platform ON T TO carvolf_console USING (true) WITH CHECK (true);
-- customer-visible tables only (job, vehicle, estimate, invoice, payment, job_event):
CREATE POLICY customer_read ON T TO carvolf_app FOR SELECT
  USING (current_setting('app.principal', true) = 'customer'
     AND garage_id IN (SELECT garage_id FROM customer_link
                       WHERE customer_account_id = current_setting('app.customer_account_id', true)
                         AND revoked_at IS NULL));
```

With no `app.garage_id` set, a query returns nothing; it does not return everything. A test proves this. The customer policy narrows access to a garage only. The per-customer filter (`customer_id IN linked`) stays in the query layer and is covered by tests.

### 5.3 App wiring

Add `db.tenant(ctx, fn)`, which opens a transaction, runs `select set_config('app.garage_id', $1, true), set_config('app.principal', $2, true)` and then calls `fn(tx)`. Every query on a scoped table goes through it.

This is the large code change: every `db.select` outside a transaction has to move inside one. Land it behind `DB_TENANT_CONTEXT=on` (the variable is set whatever the RLS state) before any table is switched on.

### 5.4 Child tables without `garage_id`

`inspection_item`, `estimate_line`, `work_order_task`, `work_order_line`, `qc_check_item`, `invoice_line`, `payment_allocation`, `part_compatibility`, `purchase_order_line` and `staff_branch` have no tenant column.

- **Recommended:** add `garage_id` to each in three steps:
  1. Add it nullable.
  2. Backfill it from the parent in batches.
  3. Set it `NOT NULL` with a foreign key, plus a `(garage_id, parent_id)` index.

  This is additive, but step 2 writes data in production, so it needs explicit approval and runs on a Neon branch first.
- **Fallback:** an `EXISTS` policy on the parent table. This needs no data change, but costs a join on every read.

### 5.5 Where the policies live and how they roll out

Policies go in `infrastructure/sql/rls-policies.sql`. It is re-runnable, like `runtime-role.sql`, and is run by a person. They are not in a Drizzle migration, because the garage build applies migrations automatically and that would switch RLS on in production at deploy time.

CI applies the script to PGlite and runs the tenant-isolation suite against it.

Rollout, one table group at a time, staging branch first:

1. CRM
2. Service
3. Finance
4. Inventory
5. System

Rollback for each table is `ALTER TABLE T DISABLE ROW LEVEL SECURITY`.

## 6. Indexes for the API

Cursor pagination sorts by `(sort_col, id)` within a garage, so each list endpoint needs `(garage_id, sort_col, id)`. Many already exist, for example `estimate_garage_current_created_idx` and `notification_user_garage_created_idx`. Add the missing ones with the endpoint that needs them, checked with `EXPLAIN` on a production-sized Neon branch. On tables with a lot of rows, build them as `CREATE INDEX CONCURRENTLY` in a hand-written migration step, approved before it runs.

## 7. Retention and cleanup (Vercel Cron, `carvolf_worker`)

| Table | Keep |
|---|---|
| `api_idempotency` | 24 h |
| `outbox_event` (published) | 7 days |
| `push_delivery` | 30 days |
| `refresh_token` (used or revoked) | 30 days after expiry |
| `payment_webhook_event` | 180 days (disputes) |
| `device` with no session for 180 days | Delete, which clears the push token |

## 8. Migration plan

Each step is one `pnpm db:generate` migration and is additive. Steps 6 and 7 are person-run.

| # | Contents | Risk | Rollback |
|---|---|---|---|
| 1 | `api_idempotency`, `idempotency_key` columns + partial unique indexes | Low | Columns unused if the flag is off |
| 2 | `row_version` columns, `job_event.visibility`, `estimate.decided_*` | Low: constant defaults mean no table rewrite | Ignore the columns |
| 3 | `device`, `session.device_id` | Low | Ignore the columns |
| 4 | `outbox_event`, `push_delivery` | Low | Stop the drain cron |
| 5 | Token rotation tables (C5), customer identity (C6), payment tables (gateway) | Low (new tables) | Flags off |
| 6 | Child-table `garage_id` add → backfill → `NOT NULL` | **Medium: writes data** | Columns stay nullable until verified |
| 7 | Roles and `rls-policies.sql` | **Medium: can hide rows** | `DISABLE ROW LEVEL SECURITY` per table, or point `DATABASE_APP_URL` back |

Before production, each migration runs on a Neon branch copied from production (`--no-env-pull`) with a row-count check. Take a point-in-time restore marker right before steps 6 and 7.

## 9. Tests

- **Migration:** `db:check`, the history check, and migrate-up on a schema-only copy.
- **Idempotency:**
  - the same key gives one row
  - the same key with a different body gives 422
  - a crash simulated after commit gives no duplicate `payment` or `job`
- **Concurrency:** a stale `row_version` gives 409.
- **Outbox:**
  - a rolled-back transaction leaves no event
  - two concurrent drainers never publish the same row twice (`SKIP LOCKED`)
- **RLS:**
  - no context gives zero rows
  - garage A's context can't read or write garage B's rows
  - the console role sees everything
  - the customer policy sees only linked garages
- **Customer identity:**
  - a customer token on a staff route gives 401
  - a revoked link hides data
  - a previous vehicle owner can't see the new owner's jobs

## 10. Open decisions

1. **C5:** whether Better Auth's `jwt` plugin and its rotation features are enough, which decides whether `refresh_token` exists.
2. **C6:** the customer account model as proposed here (a separate Better Auth instance, links made only by the garage), and the SMS/OTP provider.
3. **Payments:** a gateway account per garage, or CarVolf collecting on their behalf.
4. **§5.4:** backfill `garage_id` on the child tables, or use `EXISTS` policies.
5. **Console role:** confirm the console may stay cross-garage under RLS, with a `USING (true)` policy for its own database role.
