# Performance pass (Phase 8)

What was measured, what changed, and how to measure again. Indexes are in migration `drizzle/0006_performance_indexes.sql`; the query rewrites are listed under [Changes](#changes).

## How it was measured

- **Data:** `scripts/perf-seed.ts` on an isolated PGlite database (port 5435, never the dev database). Three garages over two years: a large one (3 branches, 20,000 customers, 25,001 vehicles, 60,000 jobs), a medium one (12,000 jobs) and a small one (2,500 jobs), plus 150 empty garages for the console. 3.25 million rows in total: 514k notifications, 431k job events, 280–290k lines each for estimates, job sheets and invoices, 155k stock movements, 149k activity-log rows, 70k invoices, 67k payments.
- **Runner:** `tests/integration/perf-explain.test.ts` (skipped unless `PERF_DATABASE_URL` is set). It calls the real query functions with realistic parameters (the large garage, branch B1, page 1 of 25, a name search, this month), captures every SQL statement they send, and runs each with `EXPLAIN (ANALYZE, BUFFERS)` inside a rolled-back transaction. Function time is the median of 5 runs after a warm-up; statement time is the median of 3 EXPLAIN runs.
- **Engine caveat:** PGlite is Postgres 18 compiled to WebAssembly: single process, no parallel workers, slower per row than native Postgres. Absolute times on Neon will be lower (expect 2–4×), and queries that `Promise.all` runs side by side run one after another here. The ranking and the before/after ratios are what carry over. Times under ~10 ms move by a few milliseconds between runs.

## Top 10 heaviest reads, before and after

Function wall time on the large garage, in milliseconds.

| # | Query (function) | Purpose | Before | After | Change |
| --- | --- | --- | ---: | ---: | --- |
| 1 | `completedStats` (this year) | Completed Services header: count, revenue, top visitor, top spender | 336 | 96 | Three queries that each rebuilt the delivered-jobs set → one query that groups per customer once and reads totals and both leaders from the groups. Invoice totals limited to the branch's delivered jobs |
| 2 | `completedStats` (all years) | Same, no year filter | 288 | 79 | Same |
| 3 | `listEstimates` | Estimates list | 226 | 22 | Labour/parts split was a garage-wide `GROUP BY` over all estimate lines joined to every row; now a correlated subquery per row on the page. Partial index `estimate (garage_id, created_at, id) where is_current` serves "newest first". Total no longer joins customer and vehicle unless searching |
| 4 | `listCompleted` | Completed Services list | 159 | 136 | Invoice totals limited to the branch's delivered jobs (half the aggregation). Still sorts every delivered job of the branch by delivery date; see [Not done](#not-done-and-follow-ups) |
| 5 | `listCustomers` (search "Sharma") | Customers list with search | 158 | 44 | Vehicle count, last visit and lifetime spend were three garage-wide aggregates joined to every customer; now correlated subqueries per row (indexed by customer). Sorting by last visit keeps the aggregate, since it needs every customer's value |
| 6 | `listInspections` | Inspections list | 156 | 19 | Issue/attention counts per row instead of a garage-wide aggregate over inspection items. Index `inspection (garage_id, status, created_at desc, id)` matches the "drafts first, newest first" order. Lighter total |
| 7 | `listDeliveries` ("All" tab) | Delivery list | 152 | 94 | Partial index `job_event (job_id, created_at) where type = 'stage_changed' and data->>'to' = 'ready_for_delivery'` for the per-row "ready since" lookup used to sort. Lighter total. (The first run's data had no ready events; with them added, the new code measured 131 ms without this index and 94 ms with it) |
| 8 | `listInvoices` (search) | Invoices list with search | 131 | 65 | Index on `(garage_id, branch_id, coalesce(issued_at, created_at), id)` for the default date order. The remaining cost is the `%term%` search (see trigram note) |
| 9 | `listCustomers` (sort by last visit) | Customers list | 98 | 34 | Per-row vehicle count and spend; only the visit aggregate stays |
| 10 | `listJobSheets` ("All" tab) | Job sheets list | 93 | 24 | Index `work_order (garage_id, created_at, id)`; total joins only job unless searching |

Also measured (same conditions):

| Query (function) | Purpose | Before | After | Change |
| --- | --- | ---: | ---: | --- |
| `listCustomers` (default) | Customers list | 85 | 4 | Per-row figures (above) |
| `qcQueue` | Sheets waiting for QC | 81 | 2 | "Waiting since" and attempt count per queued sheet instead of aggregating every work-completed event and QC check in the garage |
| `qcHistory` | QC history | 72 | 33 | Total joins vehicle only when searching |
| `listVehicles` | Vehicles list | 72 | 5 | Open jobs and last service per row; partial index `vehicle (garage_id, created_at) where deleted_at is null`. Status filter and "last service" sort keep the aggregates |
| `listInvoices` (default) | Invoices list | 63 | 7 | Date-order index; count reads only `invoice` |
| `collectionsOverview` (month / FY) | Payments → Collections | 62 / 59 | 13 / 16 | Date filters compared the column's IST date (`(received_at at time zone 'Asia/Kolkata')::date >= …`), which no index can serve; now `received_at >= <IST midnight>` (same rows), so `(garage_id, received_at)` and `(garage_id, issued_at)` apply |
| `listOutstanding` + ageing | Payments → Outstanding | 40 | 6 | Partial index `invoice (garage_id, branch_id, due_date) where status = 'issued' and total - amount_paid > 0`: the open receivables are a few percent of all invoices |
| `bellFeed` | Bell: feed + live alerts (on open) | 32 | 4 | Open-receivables index for the overdue alert; `notification (user_id, garage_id, created_at, id)` for the feed |
| `invoiceStats` | Invoices header | 31 | 11 | Index-friendly IST date ranges |
| `jobSheetStats` | Job sheets header | 29 | 1 | Every figure counts open sheets or sheets completed today; the query now skips the closed history (same counts). Partial index `work_order (garage_id, completed_at)` |
| `loadBusinessAlerts` | Header alerts | 20 | 4 | Open-receivables index |
| `headline` / `pendingQueue` | Dashboard | 15 / 13 | 4 / 2 | Open-receivables index |
| `engineerPerformance` | Dashboard | 33 | 18 | `work_order (garage_id, completed_at)` |
| `getContext` | Every request | 2.1 ms, **8 sequential round trips** | 1.5 ms, **2 parallel rounds** (7 statements) | Platform admin + memberships in one round; staff/role, branches, branch assignments, plan modules (subscription joined to plan_module) and overrides in the second. Local execution is tiny either way; on Vercel → Neon each round trip is ~1–3 ms, so this saves roughly 6 round trips per request |
| `getContext` (7 Dec 2026) | Every request | **2 rounds**, 7 statements | **1 round**, 5 statements on the garage app | The garage reads start with the memberships, for the garage the database expects them to pick (`likelyGarage`: preferred if active staff there, else first by name). Kept only if every row belongs to the garage actually chosen; otherwise, or in support mode, a second round as before. Staff record + branch assignments, and plan modules + overrides + workflow, are one statement each; the session row and user flags are one. Five statements fit one wave of the 5-connection pool (`DB_POOL_MAX`) |
| Recent Activity | Dashboard | branch count, **then** the feed | the feed only | `getContext` already reads every active branch, so it returns `seesAllBranches` and the separate count query is gone |

Unchanged and already fine: notification recipients (`notify`, 1.7 ms), unread count (0.4 ms), inventory overview (4 ms), parts list (2 ms), stock card (statements under 0.1 ms), check-in stats (1 ms), console garages list (2 ms).

Raw output of the last run: `.data/perf/before.json`, `.data/perf/after2.json` and the matching `.plans.txt` files (gitignored, regenerate with the commands below).

## Changes

**Indexes** (`drizzle/0006_performance_indexes.sql`, all plain `CREATE INDEX`; each can be dropped without data loss):

| Index | Serves |
| --- | --- |
| `estimate_garage_current_created_idx` on `estimate (garage_id, created_at, id) where is_current` | Estimates list order |
| `inspection_garage_status_created_idx` on `inspection (garage_id, status, created_at desc nulls first, id)` | Inspections list order |
| `work_order_garage_created_idx` on `work_order (garage_id, created_at, id)` | Job sheets list, All tab |
| `work_order_garage_completed_idx` on `work_order (garage_id, completed_at) where completed_at is not null` | Completed today, engineer performance |
| `job_event_ready_idx` on `job_event (job_id, created_at) where type = 'stage_changed' and data->>'to' = 'ready_for_delivery'` | Delivery "ready since" (one row per visit, tiny) |
| `invoice_garage_branch_doc_date_idx` on `invoice (garage_id, branch_id, coalesce(issued_at, created_at), id)` | Invoices list date order and date filters |
| `invoice_garage_branch_open_due_idx` on `invoice (garage_id, branch_id, due_date) where status = 'issued' and total - amount_paid > 0` | Outstanding, overdue alert, dashboard pending figures |
| `vehicle_garage_created_idx` on `vehicle (garage_id, created_at) where deleted_at is null` | Vehicles list order, live vehicle counts |
| `notification_user_garage_created_idx` on `notification (user_id, garage_id, created_at, id)` | Bell feed |

**Query rewrites** (behaviour identical; the integration suite passes unchanged):

- `src/server/auth/session.ts`: `loadContext` runs its reads in one `Promise.all` round on the pool, with a second round only when the guessed garage isn't the one chosen (support mode, or memberships changing mid-request). `tests/integration/context-one-round.test.ts` checks the result never mixes two garages and that the usual case takes five statements.
- `src/features/estimates/queries.ts`, `inspections/queries.ts`, `customers/queries.ts`, `vehicles/queries.ts`, `qc/queries.ts`: garage-wide `GROUP BY` subqueries joined to every row → correlated subqueries evaluated for the rows on the page. Kept as aggregates where a filter or sort needs every row's value.
- Totals in `estimates`, `inspections`, `job-sheets`, `invoices`, `check-in`, `delivery`, `qc` history, `vehicles`: the customer/vehicle joins are added only when the search reads them. They're inner joins on NOT NULL foreign keys (or left joins on keys), so they never changed the count.
- `src/features/completed/queries.ts`: `completedStats` is one query instead of three; invoice totals are summed only for the branch's delivered jobs.
- `src/features/payments/queries.ts`, `invoices/queries.ts`: IST date filters compare the raw timestamp with IST midnight (`istStart`, as the dashboard already did).
- `src/features/job-sheets/queries.ts`: `jobSheetStats` filters to open or completed-today sheets.

## Lists read when a form opens (31 Dec 2026)

The job card page sent the whole parts catalogue, with every model each part fits, for its Add Part and Add Service sheets. Each change to a job card refreshes the page, so each one sent it again. The lists are now read by a guarded action when the sheet opens (`loadLineOptions`, `LoadOnOpen`), and a part carries only the ids of the document's car (`fitmentFor`). Adjust Stock on the Parts Catalogue reads its parts the same way.

Measured on PGlite with 3 ms added per statement and 4 models per synthetic part. Sizes are JSON, before compression.

| Extra parts in the garage | Job card lists sent on every refresh, before | After | Read once, on opening Add Part |
| ---: | ---: | ---: | ---: |
| 0 | 20 KB, 14 statements | 1 KB, 2 statements | 9 KB |
| 1,000 | 671 KB | 1 KB | 373 KB |
| 3,000 | 1,978 KB | 1 KB | 1,108 KB |
| 6,000 | 3,938 KB | 1 KB | 2,211 KB |

Still sent with their pages: the parts lists on Part In, purchase orders and counter sales.

## Not done, and follow-ups

- **Trigram search.** `%term%` searches (`ilike`) on names, phones, registration and document numbers can't use B-tree indexes; they cost 20–80 ms on the large garage (check-in vehicle search 35 ms, invoice search 65 ms). Neon supports `pg_trgm`, and PGlite ships it as an extension, but the local `db:local` server doesn't load it, so a `CREATE EXTENSION pg_trgm` migration would break the dev and test databases. When search becomes a complaint: add `-e pg_trgm` to the `db:local` script (`@electric-sql/pglite/contrib/pg_trgm`), then GIN trigram indexes on `customer.name`, `customer.phone`, `vehicle.registration_key`, `job.job_number`, `invoice.number`, `invoice.customer_name` (the data model already plans this).
- **Completed Services** sorts every delivered visit of the branch by `coalesce(delivered_at, closed_at, updated_at)` and sums invoices per visit (136 ms list, 96 ms stats here). At several years of history, store `completed_at` and the invoice totals on the job (or a summary row written in the invoice/payment transactions) and index `(garage_id, branch_id, completed_at)`.
- **Delivery "All" tab** sorts all delivered visits by a per-row "ready since" lookup (94 ms). Storing `ready_at` on `delivery` would make it an index scan.
- **Exact totals.** List totals are exact `count(*)` over the branch's matching rows (20–60 ms each on the large garage, e.g. job sheets 34 ms, estimates 34 ms, invoice search 79 ms). A capped count (`count(*)` over `limit 10001`, shown as "10,000+") would bound this; it changes what the UI shows, so it's left for a UI decision.
- **Pool sizing.** `src/server/db/index.ts` hard-codes `max: 10`; see the runbook for making it configurable on Vercel.

## Measuring again

```bash
# 1. Isolated database (never 6006)
npx pglite-server --db=.data/perf/db --port=5435 --max-connections=20 &
export PERF_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5435/postgres
DATABASE_URL=$PERF_DATABASE_URL npm run db:migrate
DATABASE_URL=$PERF_DATABASE_URL SEED_DEMO_USERS=false npm run db:seed
npx tsx scripts/perf-seed.ts                      # ~1 minute; PERF_SCALE=0.1 for a quick run

# 2. Profile (needs BETTER_AUTH_SECRET/URL in the environment, e.g. from .env.local)
set -a; . ./.env.local; set +a
DATABASE_URL=$PERF_DATABASE_URL PERF_DATABASE_URL=$PERF_DATABASE_URL PERF_OUT=.data/perf/run \
  npx vitest run tests/integration/perf-explain.test.ts
# → .data/perf/run.json (ranked) and .data/perf/run.plans.txt (plans of the top 25)
```

On Neon, use `pg_stat_statements` for the same ranking from real traffic (see the runbook's Monitoring section).
