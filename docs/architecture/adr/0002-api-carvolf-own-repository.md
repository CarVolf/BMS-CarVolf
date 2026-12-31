# ADR 0002: CarVolf-API in its own repository

- **Status:** Accepted, 18 Dec 2026
- **Supersedes:** the single-repository part of ADR 0001, for `apps/api-carvolf` only
- **Completed:** 21 Dec 2026, when BMS-CarVolf removed its own copy of `apps/api-carvolf`

## Context

ADR 0001 put the garage app, the console and CarVolf-API in one pnpm monorepo. Over 15–18 Dec 2026, two GitHub repositories held full copies of that monorepo, `CarVolf/BMS-CarVolf` and `CarVolf/API-CarVolf`, and they drifted apart: API work landed in one, garage work and migration 0048 in the other. They were reconciled in CarVolf/BMS-CarVolf#6.

The owner wants the API to live as its own, fully independent repository, like the Android apps.

## Decision

- **CarVolf/API-CarVolf** holds only `apps/api-carvolf`, plus its own copies of the server packages it imports: `core`, `database`, `authorization`, `config` and `utils`. The repository keeps its history; the other apps were removed in an ordinary commit.
- **CarVolf/BMS-CarVolf** stays the monorepo of record for the garage and console apps and **owns the database schema and migrations**. Its garage deploy migrates production.
- Here, `packages/database` is a **read-only copy**. It has no `db:generate` or `db:migrate`; CI migrates only its own throwaway Postgres.
- Vercel project `api-carvolf` keeps deploying from this repository's `main`, with the same root directory (`apps/api-carvolf`).

## Consequences

- **Copies drift.** A fix in `packages/core` has to be made in both repositories. Each change should say whether the other repository needs it.
- **Schema changes are ordered.** Change and migrate in BMS-CarVolf first, copy `packages/database` here, then deploy the API. Deploying the API first breaks queries on columns that don't exist yet.
- **No cross-repo builds.** Nothing is published or shared at build time; each repository installs, tests and deploys alone.
- **Alternative not taken:** publishing the shared packages as private, versioned npm packages consumed by both repositories. It avoids drift, but every shared change needs a publish and a version bump. Revisit if drift becomes costly.

## Completion (21 Dec 2026)

Until 21 Dec 2026 BMS-CarVolf still carried its own copy of `apps/api-carvolf`, and API changes kept landing in both repositories. CarVolf/API-CarVolf#17 brought across what BMS-CarVolf had and API-CarVolf did not, and BMS-CarVolf then deleted `apps/api-carvolf`.

- Every `/api/*` change now goes to CarVolf/API-CarVolf only.
- Local development runs the API from a checkout of API-CarVolf beside BMS-CarVolf (`pnpm dev` there, port 6003). The garage E2E stack starts it from that checkout, or from `API_CARVOLF_DIR`.
- BMS-CarVolf's guardrails no longer scan the route handlers. API-CarVolf has its own route and surface guardrails, but not yet the tenant-scope and audit-coverage scans.

## Leftovers removed (31 Dec 2026)

- `packages/core` here no longer holds the code only `/api/*` routes used: `server/api`, the `api*.ts` views under `features/job-sheets`, `features/delivery` and `features/vehicles`, and the inspection photo archive. API-CarVolf already had the same or newer copies, with one exception: for a car the Vehicle Master can't place, the web lists universal parts only (`features/job-sheets/fitment.ts`), while the API still lists every part. Their tests moved to API-CarVolf.
- `apps/volfconsole` dropped its own `/api/auth` and `/api/health` and forwards `/api/*` to CarVolf-API under `/console`, as the garage app does. No app in this repository has an `/api` route.
- Still here, because the web pages own them: server actions. (The file routes beside the pages followed the same day, below.)

## File routes moved (31 Dec 2026)

The 23 downloads, uploads and files beside the web pages (CSV exports, the Inventory Master template, approval files, email attachments) moved to API-CarVolf as `/api/files/<page path>`. No app in this repository has a route handler; a unit test in each app keeps it so.

- **Addresses don't change.** Browsers still open `/customers/export`; the web app forwards it to `/garage/api/files/customers/export` (or `/console/...`) by the `FILE_ROUTES` list in its `next.config.ts`.
- **Same access rules.** The API's proxy applies the page's own rules (`pagePath` in `src/proxy.ts`): console files are 404 on the garage app, and garage files on the console need support mode. Each route still checks the person's right, limits the rate and writes the activity log.
- **The cost: a list and its CSV now run on two copies of the same query.** The page uses BMS-CarVolf's `packages/core`, the download API-CarVolf's. A change to a list's filters, columns or totals must be made in both, or the file stops matching the screen. The monthly register (`features/attendance/register.ts`) is kept identical in both.
- **Release order:** API-CarVolf first, then BMS-CarVolf. The other way round, every download fails until the API is deployed.
- `packages/core` here lost the CSV builders only those routes used. The master lists' export and template stay, because the import tests read them back.
- Local development without Blob storage: the API saves an attached file, and this app serves `/uploads`. Give the API `LOCAL_UPLOAD_DIR` with the full path of `apps/garage/public/uploads`.
