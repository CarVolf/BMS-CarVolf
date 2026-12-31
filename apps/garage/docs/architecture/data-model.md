# Data model

The database for CarVolf Garage: a multi-tenant SaaS where CarVolf runs the platform and each subscribing garage runs its workshop. Schema code lives in `packages/database/src/schema/` (one file per domain). This document explains the shape and the rules the code relies on.

**Status:** schema written and validated (the generated SQL applies cleanly to Postgres: 66 tables, 46 enums, 174 indexes, 149 foreign keys). **No migration has been generated into `drizzle/` yet.** That happens in plan phase 1, together with the auth refactor, after review.

---

## 1. Principles

| Rule | How |
| --- | --- |
| **Every garage's data is isolated** | Every tenant row has `garage_id`; every query filters by it in the DAL. Composite indexes lead with `garage_id`. Row-level security is the planned second line of defence (§9). |
| **One visit, one ID** | `job` is the visit. Inspection, estimate, job card, QC, invoice, delivery, gate pass and RWR all point at `job_id`. |
| **Documents are snapshots** | Estimates, job cards and invoices store their own lines and totals. An issued invoice is never edited; corrections are void + reissue. |
| **Money is exact** | Paise in `bigint` (`money()`), tax rates in basis points (`1800` = 18%), quantities in `numeric(14,3)`. No floats anywhere. |
| **Ledgers are append-only** | `stock_movement`, `job_event`, `activity_log`, `payment_allocation` are only inserted. Balances (`stock_level`, `invoice.amount_paid`) are caches updated in the same transaction. |
| **History survives** | Master records (customers, vehicles, parts, staff, suppliers) are archived with `deleted_at`, never hard-deleted. Foreign keys from documents use `restrict`. |
| **Sensitive data is minimised** | No full Aadhaar/PAN on gate passes (last 4 only), OTPs stored as hashes, salary and bank details gated by the "settings" right. |
| **Time is unambiguous** | `timestamptz` everywhere; dates (`date`) only for calendar facts (expiry, attendance day). |
| **IDs sort by time** | UUIDv7 primary keys generated in the app (`src/server/db/id.ts`), so B-tree inserts stay append-mostly. |

---

## 2. Layers

```
Platform (no garage_id)          Tenant (garage_id on every row)
───────────────────────          ─────────────────────────────────────────────
platform_admin                   garage ─┬─ branch ── bay
plan ── plan_module              │       ├─ garage_subscription, garage_addon
     └─ plan_service             │       ├─ garage_module_override
addon                            │       ├─ garage_change_request
platform_setting                 │       ├─ garage_setting, tax_rate
state ── city                    │       ├─ role ── staff ─┬─ staff_branch
vehicle_make ── model ── variant │       │                 └─ staff_attendance, leave_request
                                 │       ├─ holiday
service_category ── service_master       ├─ garage_service (its own services)
part_category_master             │       ├─ customer ── vehicle ── vehicle_ownership
part_brand_master                │       ├─ job ─┬─ job_event
                                 │       │       ├─ inspection ── inspection_item
Identity (Better Auth)           │       │       ├─ estimate ── estimate_line
user, session, account,          │       │       ├─ work_order ─┬─ work_order_task
verification                     │       │       │              ├─ work_order_line
                                 │       │       │              ├─ work_order_recommendation
                                 │       │       │              └─ qc_check ── qc_check_item
                                 │       │       ├─ delivery ── gate_pass
                                 │       │       └─ rwr_case
                                 │       ├─ garage_part_category, garage_part_brand
                                 │       ├─ part ─┬─ part_compatibility
                                 │       │        ├─ stock_level (per branch)
                                 │       │        └─ stock_movement (ledger)
                                 │       ├─ supplier ── purchase_order ── purchase_order_line
                                 │       ├─ invoice ── invoice_line
                                 │       ├─ payment ── payment_allocation
                                 │       └─ document_sequence, attachment,
                                 │          activity_log, notification
```

---

## 3. Identity, roles and access

**Better Auth only does identity** (users, sessions, passwords, OAuth later). Authorisation is ours:

- **`platform_payment`** is money owed to CarVolf itself (a plan, a bought service history, anything a Super Admin requests), never a garage's own takings (`payment`). `awaiting` → `submitted` (the payer entered a reference) → `confirmed` or `rejected`; `details` fixes what was bought when the row was created. One reference can be on only one confirmed row. Kept when its garage is erased (`garage_id` becomes null) and left out of garage backups.
- **`platform_admin`** marks a user as CarVolf Super Admin or Admin, with the console areas an Admin may open (`garages`, `plans`, `branding`, `vehicle_master`, `service_master`, `platform_settings`).
- **`role`** is per garage. Onboarding copies the system templates (Garage Admin, Manager, Service Advisor, Technician, QC Inspector, Receptionist, Store Keeper, Accountant) into the garage; the owner can then edit, duplicate or add roles. `permissions` is `{ moduleKey: ["view","create","edit","delete","export","settings"] }`, the same six rights as the prototype's matrix.
- **`staff.permission_overrides`** (nullable jsonb) holds per-person View / Edit / Delete for the modules where one person differs from their role: `{ moduleKey: ["view","edit","delete"] }`, with `[]` meaning no access. Edit grants create + edit; Export and Settings stay as the role has them while View stays on. Only modules that differ from the role are stored, and null means "same as the role". Set from Staff → a person → Permissions with the staff Settings right; never on a Garage Admin or on your own record (`src/features/staff/permission-actions.ts`).
- **`staff`** is a person who works at the garage, with an **optional** `user_id`. Technicians and drivers who never sign in can still be assigned jobs and marked present. A login maps to at most one staff record per garage; one user can work at several garages.
- **`staff_branch`** decides which branches a person can see (the header branch switcher).

**Effective access** for a request = the user's staff role permissions, with their per-person overrides applied (`staffPermissions` in `packages/authorization/src/access.ts`), ∩ the modules the garage has (plan ∩ overrides, below). The DAL computes it once per request and every query and action checks it.

**Transitional columns:** `user.role` and `user.garage_id` belong to the baseline login built before the product document arrived. Plan phase 1 moves garage roles to `staff`/`role`, makes `user.role` platform-only, and drops `user.garage_id`.

### Plans and feature gating

- `plan` holds prices and limits (`max_branches`, `max_staff`, `max_vehicles_per_month`; null = unlimited). `billing_cycle` is the one cycle it is sold on, `monthly`, `yearly` or `infinite`; null means monthly and yearly, which only plans made before 24 Dec 2026 have. An `infinite` plan is for CarVolf's own use: free, no trial, never public, and its subscriptions end on 9999-12-31, shown as No expiry. `price_yearly` is per month and billed for 12. `plan_module` lists the module keys it unlocks; `plan_addon` lists the add-ons its garages can buy (a new plan starts with every active add-on, a new add-on is offered on every plan).
- `garage_module_override` is the platform's per-garage switch. **It can switch a module on or off regardless of plan** (the prototype could only switch off; the product document asks for both).
- Module keys live in code (`packages/config/src/modules.ts`, phase 1) so routes, navigation, gating and the role matrix share one list.
- `garage_service` is each garage's own list (Settings → Services), open while the `job_services` switch is on. `category` is text on the service, so a category exists while a service uses it. `deleted_at` marks a deleted service that an estimate, job card or invoice still points at. Rows with a `service_master_id` are copies CarVolf gave garages before 24 Dec 2026: kept for those documents and never offered (`packages/core/src/features/services/scope.ts`).
- `service_category`, `service_master`, `service_master_part`, `plan_service` and `garage_service_category_exclusion` are no longer written: they belonged to the console's Service Master. Dropping them is a later migration, once CarVolf-API and the console app stop reading them.
- `garage_subscription` keeps history; a partial unique index allows one live row (`trialing`, `active`, `past_due`) per garage.

---

## 4. The service journey

```
job.stage:  checked_in → inspection | estimate → in_service → quality_check
            → ready_for_delivery → delivered            (rwr / cancelled from any open stage)
            in_service → ready_for_delivery directly when the garage has QC switched off
```

| Step | Writes |
| --- | --- |
| Check-in | `job` (number from `document_sequence` kind `job`), `job_event` |
| Create Job Card | `job` and `work_order` (source `manual`) in one transaction; visit straight to `in_service` (garages without Check-In). Vehicle first, then the customer, then how they relate: Same Owner (`job.customer_id` = owner); New Owner (same transaction closes the open `vehicle_ownership` row, opens one for the buyer, moves `vehicle.customer_id`; `job.customer_id` = buyer; earlier jobs and invoices keep theirs); Brought By (owner unchanged and billed; `job.brought_by_*` records the person, linked to a `customer` when they have a profile). The vehicle row is locked and the save refused if the owner changed since it was picked |
| Inspection | `inspection`, `inspection_item` (+ photos in `attachment`) |
| Complete inspection | `work_order` (source `inspection`), one `work_order_task` per item with an action, a `work_order_line` per "Replace" with a part |
| Estimate | `estimate` + `estimate_line`; editing a sent/approved estimate inserts a new version (`version` + 1, `is_current` moves) |
| Approve estimate | creates or updates the `work_order` (source `estimate`) |
| Add part to job card | `work_order_line` (availability `reserved`), `stock_level.reserved` += qty; if short → `pending`, job card `awaiting_parts`, optional `purchase_order` linked by `work_order_id`. Stock not counted: line `reserved`, nothing else |
| Fit part | `stock_movement` (`used_in_service`, −qty), `stock_level.on_hand` −= qty, `reserved` −= qty, line `issued` |
| Recommend future work | `work_order_recommendation` (per vehicle; resolved by a later job) |
| Extra repair found mid-job | new `estimate` version on the same job; approval updates the job card |
| Work complete | `work_order.status = awaiting_qc`; with QC switched off (Settings → Workflow): `completed` + `is_locked`, draft invoice, `job_event` `work_completed` with `qcSkipped: true` |
| QC | `qc_check` (attempt n) + items; pass → `completed` and `is_locked`; fail → back to `in_progress` with rework tasks |
| Invoice | `invoice` + `invoice_line` from the job card lines; number assigned on issue |
| Payment | `payment` + `payment_allocation`; `invoice.amount_paid` and `payment_status` updated |
| Delivery | held under Job Cards → Payments until the invoice is issued and paid or `pay_later`; then the `delivery` checklist; gate pass only when every check is ticked and the invoice is paid or `pay_later` |
| Gate | `gate_pass` scan token or OTP verified → `delivery.delivered`, `job.stage = delivered`, `closed_at` |
| RWR | `rwr_case` with stage and reason; a returning customer starts a new `job` with `reopened_from_job_id` |

Rules enforced in the service layer (not just the UI): invoice only once the job card is completed (QC pass, or Work Complete with QC switched off); delivery (queue, handover checklist, gate pass) only when paid or Pay Later; gate pass only with a complete checklist; vehicle released only on a matching scan or OTP; RWR at delivery only before exit; a PO linked to a job card can't be deleted.

---

## 5. Numbering

`document_sequence (garage_id, kind, period)` gives gap-free numbers. Allocation runs inside the business transaction:

```sql
INSERT INTO document_sequence (garage_id, kind, period) VALUES ($1, $2, $3)
  ON CONFLICT DO NOTHING;
UPDATE document_sequence SET next_value = next_value + 1
  WHERE garage_id = $1 AND kind = $2 AND period = $3
  RETURNING next_value - 1;
```

The row lock serialises concurrent issuers; a rolled-back transaction releases its number.

Document numbers are a prefix and one running count per garage per kind (period `""`), so they never repeat: `INV-0052`. The Job ID is the garage code + `_` + number (`CVG001_0062`). A CarVolf Super Admin can change each prefix and next number per garage in Settings → Numbering (support mode only; stored in `garage_setting` key `numbering`); the next number must be above every number already used with that prefix, and two series can't share a prefix. Migrations `0009` and `0010` rewrote older numbers to this format, keeping their running numbers.

| Kind | Default | Notes |
| --- | --- | --- |
| job (Job ID) | `CVG001_0142` | garage code, not editable |
| job card (work order) | `JC-0062` | |
| estimate, inspection | `EST-0012`, `INS-0003` | |
| tax invoice, payment memo, receipt | `INV-0052`, `PM-0003`, `RCT-0048` | GST: letters, digits and `-` only, running in order |
| gate pass, purchase order | `GP-0043`, `PO-0004` | |
| customer, employee | `CU-0086`, `EMP-0002` | |

GST requires invoice numbers to be unique and consecutive within a financial year and at most 16 characters, which is why invoices reset each April. The product document's `INV-YYYY-` uses calendar years; see open questions.

---

## 6. Money and GST

- Line: `taxable = qty × unit_price − discount`; `tax = round(taxable × rate / 10000)`.
- Same state as the branch's GSTIN → split into CGST and SGST (the odd paisa goes to SGST so halves always add up); different state → IGST. `invoice.is_inter_state` and `place_of_supply_state_id` record the decision.
- Invoice total = taxable + tax + `round_off` (to the rupee). Every component is stored.
- GST off → `kind = payment_memo` with zero tax and its own number series.
- `payment_status` is `unpaid | partial | paid`. **Overdue is derived** (`due_date < today and payment_status <> 'paid'`), never stored. The prototype computed it three different ways.
- Ageing for Outstanding uses `due_date` (the prototype used invoice date).

---

## 7. Inventory

- `part` is per garage; `stock_level` is per part per branch (`on_hand`, `reserved`, rack/shelf). Available = on_hand − reserved.
- Stock is counted only when a CarVolf Super Admin turns on Track Inventory for the garage (console → Garage Features → Inventory) (`garage_setting` key `inventory`, `{ trackQuantity }`, off by default). While it is off, `server/inventory/stock.ts` reserves, issues and counts nothing and writes no `stock_movement`; job card part lines are always `reserved` (never `pending`), and staff mark each part In Stock / Out of Stock by hand in `part.is_available` (receiving goods sets it true). Switching the setting re-syncs open job cards in the same transaction (`features/job-sheets/stock-mode.ts`).
- Part categories and brands come from two lists: the shared CarVolf ones (`part_category_master`, `part_brand_master`, platform console) and the garage's own (`garage_part_category`, `garage_part_brand`, Settings → Parts Master; names unique per garage ignoring case, and never a repeat of a shared name). A part points at one of them (`category_id` or `garage_category_id`, `brand_id` or `garage_brand_id`) and keeps the name in `part.category` / `part.brand`, which the catalogue filters on. Renaming a garage entry rewrites that snapshot on the garage's parts in the same transaction; deleting one is refused while a live part uses it. A one-off brand typed on a part has only the `part.brand` name.
- Every change is a signed row in `stock_movement` with a reason and a reference (`purchase_order_line`, `work_order_line`, `transfer`). Stock is never edited directly.
- Low stock = available ≤ `part.reorder_level` (the prototype used a fixed 5).
- Purchase orders support partial receipts (`quantity_received` per line, check constraint ≤ ordered) and cancellation, which the prototype lacked. Receiving inserts `purchase_receipt` movements.
- Inter-branch transfer = paired `transfer_out` / `transfer_in` movements (Business plan).

---

## 8. Indexing and query patterns

Indexes follow the screens:

| Screen | Index |
| --- | --- |
| Workboard / job cards by status | `job (garage_id, branch_id, stage, checked_in_at)`, `work_order (garage_id, status, expected_delivery_at)` |
| Engineer's queue | `work_order (engineer_staff_id, status)` |
| Vehicle / customer history | `job (vehicle_id, checked_in_at)`, `invoice (customer_id, issued_at)` |
| Outstanding | `invoice (garage_id, payment_status, due_date)` |
| Search by phone / registration | `customer (garage_id, phone)`, unique `vehicle (garage_id, registration_key)` |
| Reminders (insurance, PUC) | `vehicle (garage_id, insurance_expiry)`, `(garage_id, puc_expiry)` |
| Stock card | `stock_movement (part_id, branch_id, created_at)` |
| Audit trail | `activity_log (garage_id, created_at)`, `(entity_type, entity_id, created_at)` |

Name search beyond prefix matching will use `pg_trgm` GIN indexes on customer name, vehicle registration and part name (added with the search feature).

---

## 9. Scaling and safety

| Concern | Plan |
| --- | --- |
| Tenant isolation | DAL filter now; Postgres RLS policies on `garage_id` using `set_config('app.garage_id', …)` per transaction once the core flows are stable. |
| Growth | Row counts are dominated by `job_event`, `stock_movement`, `activity_log` and lines. Partition `activity_log` and `job_event` by month when they pass ~50M rows; everything else is fine on one primary with the indexes above for years. |
| Read load | Reports and dashboards move to a read replica or materialised views refreshed on a schedule. |
| Connections | Serverless deploys use a pooler (PgBouncer / Neon pooler); the app pool is capped at 10. |
| Backups / DR | Managed Postgres with point-in-time recovery; restore drill before go-live. |
| Files | `attachment` stores metadata only; files go to S3/R2 with signed URLs. |
| Images | Brand logos, garage icons and covers are public images in Vercel Blob (`src/server/storage.ts`; `public/uploads` locally). `garage.logo_key` / `cover_key` hold the image URL; null shows the Super Admin's default from `platform_setting` `brand_assets` (`brandLogoLight`, `brandLogoDark`, `garageIcon`, `garageCover`), then the built-in artwork. Only a Super Admin changes `brand_assets`; a garage changes its own icon and cover with Garage Profile edit. The garage icon prints at the top of every document. |
| Data residency | Choose an India region (open question). |

### API platform tables (migrations 0036–0039)

These support `/api/v1` and the mobile apps. The full design, including what is still waiting on decisions, is in `docs/architecture/api-platform-database.md` at the repo root. No app code reads or writes them yet.

| Table or column | Purpose |
| --- | --- |
| `api_idempotency` | `Idempotency-Key` ledger for API writes. Stores the response so a retry can replay it. Purged after 24 h. |
| `idempotency_key` on `job`, `invoice`, `payment`, `purchase_order` | The key, unique per garage when set, so a retry after a crash can't create a second record. Null for records created on the web. |
| `row_version` on `job`, `work_order`, `inspection`, `estimate`, `invoice`, `purchase_order`, `customer`, `vehicle` | Optimistic concurrency for API edits (`If-Match`). Starts at 0. |
| `job_event.visibility` | `internal` or `customer`. Only `customer` events will reach the customer app. |
| `estimate.decided_channel`, `decided_by_user_id`, `decided_by_customer_account_id`, `decided_version`, `decided_total` | Who decided an estimate, through which channel, and the exact version and total they saw |
| `device`, `session.device_id` | Phones running a CarVolf app, and their push tokens. A push token is unique, so a shared phone only gets pushes for whoever signed in last. |
| `outbox_event` | Transactional outbox, written in the business transaction and drained to push and realtime |
| `push_delivery` | One push attempt per event per device |

### Appointments and the customer app

Added in migration 0061. The plan is `docs/architecture/customer-app.md` at the repo root.

| Table | Purpose |
| --- | --- |
| `appointment` | A visit booked ahead, by staff or in the customer app. Keeps the caller's name, mobile and vehicle as given; `customer_id`, `vehicle_id` and `job_id` are filled when known, at the latest when the vehicle arrives. `scheduled_for` is the time that stands, `requested_for` the one first asked for. |
| `customer_link` | One car owner's registration with one garage. Only staff set `linked` and its `customer_id`, which has no foreign key so a backup restore can't cut the customer's access. |
| `customer_account_vehicle` | The car owner's own vehicles, across garages. The latest `current_since` is the one shown first. |
| `customer_account`, `customer_session`, `customer_auth_account`, `customer_verification` | Car owners' sign-in, apart from staff. A customer is their verified email; `phone_number` is a contact detail nobody checks. Nothing writes to them until CarVolf-API has the customer sign-in. |

---

## 10. Planned tables (later releases)

Not in the schema yet, to avoid designing ahead of the screens:

| Release | Tables |
| --- | --- |
| R2 Grow | `pickup_request` + `pickup_trip_event`, `lead` + `lead_activity`, `membership_plan` (platform templates) + `garage_membership_plan` + `membership` + `coupon` + `coupon_redemption`, `campaign` + `campaign_recipient`, `reminder`, `message_log` (WhatsApp/SMS/email with provider ids), `feedback` + `complaint`, `stock_transfer`, `report_run` + `report_schedule`, `staff_leave` |
| R3 | `ai_prediction`, `vehicle_health_score`, public booking tables, fleet/insurance integrations, white-label settings |

---

## 11. Decisions that change the schema

1. **Job ID counter (D10):** lifetime (`period = ''`) or yearly reset? Currently lifetime.
2. **Invoice series:** financial-year series `INV/2026-27/0001` (GST-compliant, recommended) vs the document's `INV-2026-0001` (calendar year).
3. **Duplicate vehicles:** registration is unique per garage (enforced); duplicate phone numbers are allowed and flagged. Confirm.
4. **Customers across branches:** customers and vehicles belong to the garage, shared by its branches (not per branch). Confirm.
5. **Starter plan (D2):** the prototype still has it in places; the schema supports any plan rows.
6. **Membership tiers (D1):** one list (Silver, Gold, Platinum) as platform templates that garages may customise.
