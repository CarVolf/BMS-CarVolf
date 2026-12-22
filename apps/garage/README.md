# CarVolf Garage

A subscription platform for car service garages in India: the service journey from check-in to gate pass, plus customers, vehicles, inventory, billing and staff. CarVolf runs a platform console to onboard garages, sell plans and maintain shared master data.

- All docs, with an index: [docs/README.md](docs/README.md)
- Product scope and build order: [docs/plan/roadmap.md](docs/plan/roadmap.md) (roadmap) and [docs/plan/screens.md](docs/plan/screens.md) (per-screen specs)
- Database: [docs/architecture/data-model.md](docs/architecture/data-model.md)
- UI rules: [docs/design/design-system.md](docs/design/design-system.md)

**Status:** Release 1 is built (phases 1–7, and phase 8 hardening). Next is a pilot with one garage; what it needs is listed in the roadmap and the runbook.

## Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Framework | Next.js 16 (App Router, Turbopack, Cache Components, partial prerendering), React 19, TypeScript | Server components and server actions keep data access on the server |
| Database | PostgreSQL + Drizzle ORM | Relational data with transactions (invoices, stock ledger, numbering); typed, close to SQL |
| Identity | Better Auth (email + password) | Sessions in our own database; authorisation is ours (below) |
| UI | Ghost-UI (Radix UI + Tailwind CSS v4), SJ Pro, lucide | Components live in the repo (`src/components/ui`, `src/components/carvolf`) |
| Lists & forms | TanStack Table v9 (server-driven), React Hook Form + Zod | One validation schema for form and server action |
| Tests | Vitest (unit + Postgres integration), GitHub Actions CI | Typecheck, lint, test, build on every PR |
| Charts (phase 6) | Recharts through the `chart` component in `src/components/ui`, themed with CarVolf tokens | Composable React/SVG, works with server-aggregated data, matches the component library |

Medusa was considered and not adopted: it's an e-commerce engine (cart, checkout) and the garage workflow doesn't fit its order model. Revisit only for an online parts store, as a separate storefront.

## Architecture

```
src/
  app/
    (auth)/login                  Sign-in (dev builds can pre-fill a test account)
    (garage)/…                    Garage app: /overview, /check-in, /job-sheets, /invoices, /staff, …
    admin/…                       CarVolf platform console (Super Admins / Admins)
    no-access/                    Shown when a role, plan or garage status blocks a page
    api/auth/[...all]/            Better Auth handler
  proxy.ts                        Redirects visitors with no session cookie (optimistic only)
  config/
    modules.ts                    Module registry: keys, groups, routes, plan defaults, landing order
    module-icons.tsx              Sidebar icons (kept out of the registry so scripts don't load React)
    role-templates.ts             The eight default garage roles and their rights
    status.ts                     Domain status → tag colour
  lib/
    access.ts                     Pure access rules: enabled modules, can(), landing page
    money.ts                      Paise maths, GST (CGST/SGST/IGST), Indian amount in words
    numbering.ts                  Financial year, document number formats, registration keys
    list-params.ts, action.ts     URL list state; server action result type
  server/
    auth/session.ts               DAL: getContext, requireGarage, requireModule, assertCan, requirePlatform
    auth/auth.ts                  Better Auth config (identity only)
    actions/context.ts            Switch active branch / garage
    db/schema/*.ts                Tables, one file per domain (66 tables)
    db/sequence.ts                Gap-free document numbers inside transactions
    db/scope.ts                   Tenant filter helpers
    audit.ts                      Activity log writer
    db/seed/data/*.json           Master data extracted from the original prototype
  features/<module>/              Module code: queries.ts, actions.ts, schemas.ts, components
  components/
    ui/                           Ghost-UI components (Radix), CarVolf charts and helpers
    data-table/                   DataTable, toolbar (search), pagination
    forms/                        FormField
    layout/                       App shell, nav, branch switcher, page header, empty and planned states
tests/unit, tests/integration     Vitest
../../packages/database          Schema (src/schema), SQL migrations (drizzle/), inGarage scoping: @bms-carvolf/database
scripts/seed.ts                   Master data, plans, demo garage and logins (idempotent)
docs/                             Plan, data model, design system, legacy reference
```

### Access control

Effective access for a request = **the person's role rights ∩ the modules their garage has**.

- **Garage modules** = the plan's modules (`plan_module`), then CarVolf's per-garage overrides (`garage_module_override`, on or off), limited to its product lines (`garage_product`; none stored means Garage and Inventory Management), plus always-on modules (Overview, Garage Profile, Settings, Subscription).
- **Role rights** come from the garage's `role` (view, create, edit, delete, export, settings per module). Eight templates are copied into each garage and can be edited.
- **Staff** may exist without a login (drivers, helpers). A login maps to one staff record per garage; people can work at several garages and switch.
- **Branches**: Garage Admins see all branches; others see their assigned ones. The header switcher sets the active branch.
- **Platform admins** (`platform_admin`) use `/admin`; Admins are limited to their areas.

Enforcement:

1. `proxy.ts` only redirects visitors with no session cookie.
2. Every page calls `requireModule(module)` (or `requirePlatform(area)`); server actions call `assertCan(module, right)`. These are the security boundary.
3. Queries authorise themselves and filter by `garage_id` (`src/features/staff/queries.ts` is the reference).
4. Navigation hides what the person can't open, using the same `can()`. Cosmetic only.
5. After sign-in each person lands on the first screen their role allows (technicians on Job Cards).

## Getting started

Requires Node 20+. No Postgres install is needed: `npm run db:local` runs PGlite (Postgres in WebAssembly) on port 6006 with data in `.data/` (gitignored). Production uses any Postgres.

```bash
cp .env.example .env.local
```

Set `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:6006/postgres`, `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, and for local testing `SEED_DEMO_USERS=true` and `DEV_LOGIN_AUTOFILL=true`. Start the database in its own terminal:

```bash
npm run db:local
```

Then:

```bash
npm run db:migrate && npm run db:seed && npm run dev
```

Open http://localhost:6002. With the demo seed, every login below uses `SEED_OWNER_PASSWORD` (the domain follows `SEED_OWNER_EMAIL`):

| Login | Role | Lands on |
| --- | --- | --- |
| `owner@…` (your `SEED_OWNER_EMAIL`) | Garage Admin | Overview, everything |
| `manager@…` | Garage Manager | Overview |
| `advisor@…` | Service Advisor | Overview |
| `technician@…` | Technician | Job Cards |
| `qc@…` | QC Inspector | Job Cards |
| `reception@…` | Receptionist | Overview |
| `store@…` | Store Keeper | Job Cards |
| `accounts@…` | Accountant | Overview |
| `superadmin@…` | CarVolf Super Admin | Platform console |

| Script | Purpose |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js |
| `npm run typecheck` / `lint` | Checks |
| `npm test` | Unit tests; set `TEST_DATABASE_URL` to also run Postgres integration tests |
| `npm run db:local` | Local Postgres (PGlite) on :6006 |
| `npm run db:generate` / `db:migrate` | Create / apply migrations (schema and SQL live in `packages/database`) |
| `npm run db:seed` | Master data, plans, and (dev) the demo garage and logins |
| `npm run db:demo` | Six months of demo visits, invoices, payments, RWR and POs in the demo garage CVG001 (dev, runs once) |
| `npm run db:studio` | Browse the database |
| `npm run test:e2e` / `test:e2e:ui` | Playwright end-to-end, permission, responsive, keyboard and axe accessibility tests on an isolated stack (PGlite :5434, app :3100); your dev database and server are untouched |

## Operations

- [docs/operations/runbook.md](docs/operations/runbook.md): deploying on Vercel + Neon (Mumbai), environment variables, migrations, backups and the restore drill, monitoring (`GET /api/health`, Sentry), incidents, DPDP notes, and bootstrapping production (`scripts/bootstrap-production.ts`).
- [docs/operations/performance.md](docs/operations/performance.md): how the heaviest queries were measured and indexed, and how to measure again.

## Not done yet

See the phase list in [docs/plan/roadmap.md](docs/plan/roadmap.md). Still open before a production pilot: an email provider (invites, password reset), file storage (logos, photos), a git remote with CI running typecheck, lint, tests, E2E and migrations, and the Vercel/Neon accounts described in the runbook.
