# CarVolf Console

The CarVolf platform console. CarVolf staff (Super Admins and Admins) use it to:
- onboard garages and approve sign-ups;
- manage plans, subscriptions and add-ons;
- maintain the master data (vehicles, services, parts, locations);
- manage branding and invite other admins.

Garage staff use the garage app, which lives in its own repository (`CarVolf/CVBMS-Garage`, deployed at garage.carvolf.com). Both apps use the same PostgreSQL database.

## Stack

| Concern | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router, Turbopack, Cache Components), React 19, TypeScript |
| Database | PostgreSQL + Drizzle ORM (schema shared with the garage app; see below) |
| Identity | Better Auth (email + password), sessions in the database |
| UI | Ghost-UI components in `src/components/ui`, CarVolf tokens in `src/app/globals.css` |
| Tests | Vitest (unit, guardrails, Postgres integration), GitHub Actions CI |

## Layout

```
src/
  app/
    admin/…                 Console pages: garages, approvals, plans, masters, branding, users, profile
    (auth)/login            Sign-in ("CarVolf Console")
    set-password, change-password, no-access
  features/platform/…       Console features: queries, actions, forms
  server/
    auth/session.ts         Data access layer: pages call requirePlatform(area), actions assertPlatform(area)
    db/schema/…             Drizzle schema (a copy of the garage app's; see below)
  lib/surface.ts            Who may sign in here: active console admins only
  proxy.ts                  Redirects to /admin and to sign-in (convenience, not a security check)
```

## The API

This app has no route handlers. `next.config.ts` forwards `/api/*` (sign-in, health) and the downloads in its `FILE_ROUTES` list to CarVolf-API, which lives in [CarVolf/API-CarVolf](https://github.com/CarVolf/API-CarVolf), as `/console/api/*`.

Signing in locally needs that API running on http://localhost:6003 (or wherever `API_ORIGIN` points) as the console, with the same database and secret as this app: `APP_SURFACE=console`, `BETTER_AUTH_URL=http://localhost:6001`, and this app's `DATABASE_URL` and `BETTER_AUTH_SECRET`. To serve the garage app from the same API, use `APP_SURFACE=api` with `CONSOLE_APP_URL` and `CONSOLE_BETTER_AUTH_SECRET` instead.

## Shared with the garage app

This app was split from the garage app at commit `685385f`; both now live in the BMS-CarVolf monorepo.

- **Database schema and migrations** are shared through `packages/database` (`@bms-carvolf/database`). Change them there; see its README. This app's `drizzle.config.ts` re-exports the shared config, so `db:migrate:test` builds the test database from the same migrations. Production migrations run on the garage deploy only.

- **Shared packages** (one copy, both apps): access rules and app-surface rules (`@bms-carvolf/authorization`), modules, roles and navigation (`@bms-carvolf/config`), the UI kit and module icons (`@bms-carvolf/ui`), design tokens (`@bms-carvolf/design-tokens`) and formatting (`@bms-carvolf/utils`).
- **Still copied** until the auth split (ADR 0001, phase 5): `src/server/auth`, `src/app/globals.css`, `src/config/status.ts`, and the layout, forms and data-table components. Change them in both apps in the same commit.

## Support mode (Open Garage)

Open Garage let a Super Admin work inside a garage using the garage's own screens. Those screens aren't in this repository, so Open Garage is switched off here (`SUPPORT_HANDOVER_READY` in `src/features/platform/support/actions.ts`). The garage-side data erase tool, which runs in support mode, isn't here either.

The next step is a hand-over:
1. The console issues a short-lived, single-use support token.
2. garage.carvolf.com exchanges it for a support session on its own domain.

Until that ships, volfconsole.carvolf.com keeps deploying from `CarVolf/CVBMS-Garage`, and this repository is not connected to Vercel.

## Getting started

```bash
npm install
cp .env.example .env.local   # fill in DATABASE_URL and BETTER_AUTH_SECRET
npm run dev
```

The local database comes from the garage repository:
1. Run `npm run db:local`, `npm run db:migrate` and `npm run db:seed` there.
2. Point `DATABASE_URL` here at that database.
3. Sign in with the Super Admin demo login listed in that repository's README.

To run the tests:

```bash
TEST_DATABASE_URL=<postgres url> npm run db:migrate:test && npm test
```

## Deploying

The Vercel project is `carvolf-console`, at volfconsole.carvolf.com. Only `main` builds (`scripts/vercel-ignore-build.sh`).

Production variables:

| Variable | Value |
| --- | --- |
| `APP_SURFACE` | `console` |
| `BETTER_AUTH_URL` | `https://volfconsole.carvolf.com` |
| `GARAGE_APP_URL` | `https://garage.carvolf.com` |
| `BETTER_AUTH_SECRET` | The console's own secret, not the garage app's |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DB_POOL_MAX`, `BLOB_READ_WRITE_TOKEN` | Same as the garage project |
