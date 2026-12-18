# CarVolf-API on Vercel (`api-carvolf`)

`apps/api-carvolf` deploys as its own Vercel project, **`api-carvolf`**, in team `xcarvolf`, beside
`garage-carvolf` and `volfconsole-carvolf`. One deployment serves both apps (`APP_SURFACE=api`): the web apps forward `/api/*`
to it under `/garage` or `/console` (`API_ORIGIN`, `apps/garage/next.config.ts`), and the mobile apps
can call it directly (`/api/v1`, `/api/console/v1`).

Config lives in `apps/api-carvolf/vercel.json`: region `sin1` (beside Neon `lucky-thunder`,
Singapore), the ignored-build step `scripts/ignore-build.sh` (production builds of `main` only,
and only when this app or a shared package changed), and the two crons
(`/api/cron/garage-backups`, `/api/cron/archive-inspection-photos`, up to 300 s each). The crons
moved here from `apps/garage/vercel.json`.

## Set up (a person does this; never Claude)

1. Create the project in team `xcarvolf`: name `api-carvolf`, the **`CarVolf-BMS/API-CarVolf`**
   repository (named `XCarVolf/CarVolf-API` until 15 Dec 2026, then moved to the `CarVolf-BMS` organization; used for this project only, local remote `api`;
   the web projects stay on `CarVolf-BMS/BMS-CarVolf`), root directory `apps/api-carvolf`, "Include files outside the root directory" **on** (pnpm installs
   the whole workspace). Framework Next.js; install and build commands auto-detected.
2. Environment variables (Production). Several are **copies**, not new values: sessions and mobile
   tokens already issued are signed with them.

   | Variable | Value |
   |---|---|
   | `APP_SURFACE` | `api` |
   | `BETTER_AUTH_SECRET` | copy of `garage-carvolf`'s |
   | `BETTER_AUTH_URL` | `https://garage.carvolf.com` |
   | `CONSOLE_BETTER_AUTH_SECRET` | copy of `volfconsole-carvolf`'s `BETTER_AUTH_SECRET` |
   | `CONSOLE_APP_URL` | `https://volfconsole.carvolf.com` |
   | `LINK_SIGNING_SECRET` | the value both web projects share |
   | `CRON_SECRET` | any strong value; Vercel Cron sends it as `Authorization: Bearer …` |
   | `DATABASE_URL` | the production Neon URL (as on `garage-carvolf`) |
   | `BLOB_READ_WRITE_TOKEN` | the Blob store token. Not set on either web project yet, so uploads are refused there too |
   | `MOBILE_API_ENABLED`, `CONSOLE_API_ENABLED`, `BACKUP_*`, `GOOGLE_OAUTH_*`, `SENTRY_*`, `GARAGE_APP_URL` (optional) | as on the web projects; see `apps/api-carvolf/.env.example` |

   Never connect the Neon integration to this project as a second store: removing a store deletes its
   database. Paste `DATABASE_URL` by hand.
3. Domain: add `api.carvolf.com` to `api-carvolf`.

## Cut over, in this order

The ignored-build step skips CLI deploys with no branch, so builds come from `main`, or a dashboard
Redeploy of a `main` commit.

1. Steps 1–3 above, then push `main` to `API-CarVolf` (`git push api main`). `api-carvolf`
   builds; check `https://api.carvolf.com/api/health`.
2. Set `API_ORIGIN=https://api.carvolf.com` on `garage-carvolf` and `volfconsole-carvolf` (build and
   runtime; it is read at build time) and redeploy both. Their `/api/*` now forwards to `api-carvolf`.
3. Push the same `main` to `BMS-CarVolf`. It removes the crons from `garage-carvolf`, so they run once, on `api-carvolf`. Check
   the next 21:00 / 21:30 UTC runs in `api-carvolf` → Cron Jobs.

Migrations stay with the `garage-carvolf` deploy (`vercel-build`); `api-carvolf` never migrates. A
release that changes the schema must reach `garage-carvolf` before `api-carvolf` serves it.

## Rollback

- Point `API_ORIGIN` back, or revert the merge: the web apps served `/api/*` themselves before it.
- `APP_SURFACE=garage` or `console` on `api-carvolf` makes it serve one app only.

## Open: client IP for rate limits

On Vercel, core reads `x-real-ip` (`packages/core/src/server/rate-limit.ts`). Mobile apps calling
`api-carvolf` directly are keyed on their own IP. Browser requests reach it through the web app's
`/api/*` rewrite; whether `x-real-ip` there is the user's or Vercel's proxy address is **not
verified**. Check it on the first deploy before relying on per-IP sign-in limits.
