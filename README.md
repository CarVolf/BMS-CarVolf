# BMS-CarVolf

CarVolf Business Management System: a subscription platform for car service garages in India. Garages run the whole service journey in it, from check-in to gate pass, plus customers, vehicles, inventory, billing and staff. CarVolf staff use a separate console to onboard garages, sell plans and maintain shared master data.

One repository holds two independently deployed Next.js apps, the customer website (sample data, not deployed yet) and the packages they share.

**Status:** Release 1 is built. Next is a pilot with one garage. Before that, email (Resend) has to be switched on; the full list is under [Open items](#open-items).

## What's in the repository

| Path | Package | What | Production |
|---|---|---|---|
| `apps/garage` | `garage-carvolf` | CVBMS Garage, the garage ERP. Its deploy applies database migrations. | garage.carvolf.com |
| `apps/volfconsole` | `volfconsole-carvolf` | CVBMS VolfConsole, the platform console for CarVolf staff | volfconsole.carvolf.com (see [Deployment](#deployment)) |
| `apps/customer` | `customer-carvolf` | CarVolf for car owners: register, choose a garage, book a service. Runs on sample data; not deployed | n/a |
| `packages/core` | `@bms-carvolf/core` | Server code moved out of `apps/garage` so a separate API app can share it: features (actions, queries, schemas, services), auth, db, API helpers, env, lib, config. Same layout as the app's `src`; import `@bms-carvolf/core/<path>` | n/a |
| `packages/database` | `@bms-carvolf/database` | Schema, migrations, tenant scoping (see its README) | n/a |
| `packages/config` | `@bms-carvolf/config` | Modules, rights, plan defaults, role templates, navigation, platform areas | n/a |
| `packages/authorization` | `@bms-carvolf/authorization` | Pure access rules (`can`, role rights ∩ garage modules) and app-surface rules | n/a |
| `packages/ui` | `@bms-carvolf/ui` | CarVolf UI kit (Ghost-UI on Base UI / Radix), hooks, module icons | n/a |
| `packages/design-tokens` | `@bms-carvolf/design-tokens` | Colours (brand #1C70D4 / #FF1619), component slot styles, data-* variants | n/a |
| `packages/utils` | `@bms-carvolf/utils` | Framework-free helpers (formatting) | n/a |
| `infrastructure/scripts` | n/a | Deploy helpers shared by both apps | n/a |
| `docs/` | n/a | Monorepo-level architecture, security and deployment docs. App docs stay in `apps/*/docs`. | n/a |

## Stack

| Concern | Choice |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack, Cache Components), React 19, TypeScript |
| Database | PostgreSQL (Neon in production) with Drizzle ORM. One schema and one migration history, in `packages/database` |
| Identity | Better Auth: email and password, sessions in our database. Each app has its own sessions and secret. The console also requires an authenticator app (MFA). |
| Authorization | Our own: role rights ∩ the garage's modules (below) |
| UI | Ghost-UI (Base UI / Radix + Tailwind CSS v4), SJ Pro, lucide icons |
| Forms and lists | React Hook Form + Zod, TanStack Table (server-driven) |
| Files | Vercel Blob in production; `public/uploads` locally |
| Tests | Vitest (unit and Postgres integration), Playwright (garage end-to-end and accessibility) |
| Workspace | pnpm 9 workspaces, Turborepo, Node 24 |

## Access control

Effective access for a request is **the person's role rights ∩ the modules their garage has**.

- **Garage modules** are the plan's modules, then CarVolf's per-garage overrides, plus the always-on ones (Overview, Garage Profile, Settings, Subscription).
- **Role rights** (view, create, edit, delete, export, settings per module) come from the garage's roles. Eight templates are copied into each garage and can be edited.
- **Branches**: Garage Admins see every branch; other staff see the ones they're assigned to.
- **Platform admins** (Super Admin, Admin) use the console. Admins are limited to their areas.

Pages call `requireModule` / `requirePlatform` and server actions call `assertCan` / `assertPlatform`; those are the security boundary, and every query filters by `garageId`. The full roles, rights and scopes are in `docs/security/rbac-permission-matrix.md`.

## Local development

You need Node 24 (`.nvmrc`) and pnpm through Corepack. Postgres doesn't need to be installed: the garage app runs PGlite (Postgres in WebAssembly) on port 6006.

1. Turn on Corepack once per machine, so `pnpm` and Turborepo are on your PATH (until then, prefix commands with `corepack`):

   ```bash
   corepack enable
   ```

2. Install:

   ```bash
   pnpm install
   ```

3. Create each app's env file and fill in `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:6006/postgres`, `BETTER_AUTH_SECRET` (`openssl rand -base64 32`, a different one per app), and for the garage app `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, `SEED_DEMO_USERS=true` and `DEV_LOGIN_AUTOFILL=true`. The comments in `.env.example` explain every variable.

   ```bash
   cp apps/garage/.env.example apps/garage/.env.local
   ```

   ```bash
   cp apps/volfconsole/.env.example apps/volfconsole/.env.local
   ```

4. Start the database in its own terminal:

   ```bash
   pnpm --filter garage-carvolf db:local
   ```

5. Migrate and seed it (master data, plans, the demo garage CVG001 and its logins):

   ```bash
   pnpm --filter garage-carvolf db:migrate && pnpm --filter garage-carvolf db:seed
   ```

6. Run CarVolf-API, which every `/api/*` request (sign-in included) goes to. It lives in its own repository, [CarVolf/API-CarVolf](https://github.com/CarVolf/API-CarVolf); keep a checkout beside this one (`…/API-CarVolf` next to `…/BMS-CarVolf`) and start it there:

   ```bash
   pnpm install && pnpm dev
   ```

   It serves http://localhost:6003, where both apps forward `/api/*`, and every download, upload and file beside a page, locally.

7. Run the apps, each in its own terminal:

   ```bash
   pnpm dev:garage
   ```

   ```bash
   pnpm --filter volfconsole-carvolf dev
   ```

The garage app opens on http://localhost:6002 and the console on http://localhost:6001 (set in each app's `dev` script). With the demo seed, every login uses `SEED_OWNER_PASSWORD`, on the domain of `SEED_OWNER_EMAIL`:

| Login | Role | App |
|---|---|---|
| `owner@…` (your `SEED_OWNER_EMAIL`) | Garage Admin | Garage |
| `manager@…` | General Manager | Garage |
| `cco@…` | CCO | Garage |
| `technician@…` | Technician | Garage (lands on Job Cards) |
| `bodyshop@…` | Bodyshop Technician | Garage (lands on Job Cards) |
| `inventory@…` | Inventory Manager | Garage |
| `superadmin@…` | CarVolf Super Admin | Console (sets up an authenticator on first sign-in) |

For six months of demo visits, invoices and purchase orders in CVG001, run `pnpm --filter garage-carvolf db:demo` once.

## Scripts

From the repository root:

| Script | Purpose |
|---|---|
| `pnpm dev:garage` / `pnpm dev:volfconsole` | Run one app |
| `pnpm build` | Build everything |
| `pnpm check` | Typecheck, lint, tests and design rules across the workspace |
| `pnpm typecheck` / `lint` / `test` / `check:design` | One check at a time |
| `pnpm db:generate` | Create a migration after changing `packages/database/src/schema` |

In `apps/garage` (or with `pnpm --filter garage-carvolf <script>`):

| Script | Purpose |
|---|---|
| `db:local` | Local Postgres (PGlite) on :6006, data in `.data/` |
| `db:migrate` / `db:seed` / `db:demo` | Apply migrations / master data and demo logins / demo history |
| `db:studio` | Browse the database |
| `test:e2e` | Playwright end-to-end, permission, responsive and accessibility tests on an isolated stack (PGlite :5434, app :3100) |

Postgres integration tests run when `TEST_DATABASE_URL` is set. Point it at a throwaway database, never at your dev database. Garage tests run with `APP_SURFACE` unset; console tests with `APP_SURFACE=console`.

## Branches and environments

`main` is the only deployed branch. Staging is no longer deployed (since 8 Dec 2026); the `staging` branch and its Neon database are kept but unused.

| Branch | Environment | Host | Database |
|---|---|---|---|
| `main` | Production | Vercel (team `xcarvolf`): `garage-carvolf`, `volfconsole-carvolf` | Neon `quiet-cherry-82250960` (`db-carvolf`, Singapore), branch `main` |
| any other | Your machine (`pnpm dev`) and CI | not deployed | a local database |

The workflow:

1. Work on a branch and test it locally (`pnpm dev`).
2. Open a pull request into `main`; CI runs on it.
3. Merge it to release.

Vercel builds production from `main` only; every other branch, `staging` included, and every pull request is skipped (guard in `apps/garage/scripts/vercel-ignore-build.sh`). Each app rebuilds only when its folder, a shared package or the workspace files change (`infrastructure/scripts/app-changed.sh`).

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`:

- **garage** and **volfconsole**, each against a throwaway Postgres 17: typecheck, lint, design rules, migrations, tests and a production build.
- **shared packages**: package typecheck and tests, migration history check, and a check that the schema matches the committed migrations.
- **dependency audit**: fails on high or critical advisories in production dependencies.

Vercel also runs the Turborepo `ci`-tagged checks on its builds.

## Deployment

- **Production** deploys from `main` to Vercel's US East region (`iad1`), beside the production database (Neon `aws-us-east-1`); India (`bom1`, `aws-ap-south-1`) remains the target. The `garage-carvolf` build applies pending migrations before it builds. The console never migrates.
- **The console in production** is still built from `apps/garage` with `APP_SURFACE=console`, because `apps/volfconsole` doesn't have Owner Emails, Console Settings or Open Garage yet (ADR 0001, phase 4).
- **Secrets** are set by a person, never committed and never by an AI agent: `sh infrastructure/scripts/set-production-secrets.sh`. `DATABASE_URL` and `BLOB_READ_WRITE_TOKEN` come from the Vercel-connected Neon and Blob stores.
- **First production setup**: after the first garage build has migrated the database, run `sh infrastructure/scripts/bootstrap-production-admin.sh` to load master data and create the first Super Admin.
- **Operations**: `apps/garage/docs/operations/runbook.md` covers environment variables, backups and the restore drill, monitoring (`GET /api/health`, Sentry), incidents and DPDP notes.

## Working rules

- Shared code lives in `packages/`; import it as `@bms-carvolf/<package>/<entry>`. A new dependency goes into the app or package that imports it.
- Schema and migrations change only in `packages/database`. Run `pnpm db:generate` and commit the SQL; never edit an applied migration.
- Some code is still copied in both apps: `src/server/auth` and `src/config/status.ts` (the garage side now in `packages/core/src`), `src/app/globals.css`, and the layout, forms and data-table components. Change it in `apps/garage`, then port it to `apps/volfconsole` in the same commit.
- Authorization changes update `docs/security/rbac-permission-matrix.md` in the same change.
- Use `pnpm` only; never add a `package-lock.json`.

## Read first

- `docs/architecture/adr/0001-monorepo-and-modular-monolith.md`: the monorepo decision and the phase plan.
- `docs/architecture/customer-app.md`: the customer Android app: scope, sign-in, data and phases.
- `docs/security/rbac-permission-matrix.md`: roles, rights, scopes, security progress and open gaps.
- `apps/garage/docs/README.md`: product, data model, design system and operations docs, with an index.
- `apps/garage/CLAUDE.md` and `apps/volfconsole/CLAUDE.md`: each app's non-negotiable rules.

## Open items

- Email through Resend (invites, password reset, offer emails); needed before the pilot.
- Console hand-over: move the remaining console screens into `apps/volfconsole` and build the console from there (ADR 0001, phase 4). Open Garage support mode needs a support-token hand-over between the two domains first.
- Product decisions on the RBAC matrix: G7 (default branch for unassigned staff) and G9 (which console garage operations become Super-Admin-only).
