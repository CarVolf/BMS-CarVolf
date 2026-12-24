# Operations runbook

How CarVolf Garage runs in production and what to do when something needs attention. Hosting: **Vercel** (Next.js, Node runtime) and **Neon Postgres**. The target is both in India (Vercel `bom1`, Neon `aws-ap-south-1`), which keeps customer data in-country and app-to-database latency to a few milliseconds. **Since 8 Dec 2026 production runs in Singapore instead:** since 15 Dec 2026 on Neon project `quiet-cherry-82250960` (`db-carvolf`, `aws-ap-southeast-1`, branch `main`; the Vercel store `db-carvolf`, so removing that store or the Neon integration in Vercel deletes the database) with Vercel functions in `sin1` beside it. Each request makes one India–Singapore round trip, and customer data is outside India until the move to India (roadmap P-1). Production was rebuilt empty on 15 Dec 2026; the earlier databases (`lucky-thunder-34174084`, `lucky-mouse-08622826`) were dropped with no rollback copy.

Nothing here has been provisioned yet. Sections marked **To set up** are steps for the person creating the accounts.

Contents: [Architecture](#architecture-at-a-glance) · [Garage app and console](#garage-app-and-console) · [Vercel](#vercel-project) · [Neon](#neon-database) · [Deploying](#deploying) · [Rollback](#rolling-back) · [First production setup](#first-production-setup) · [Backups and restore drill](#backups-and-restore-drill) · [Monitoring](#monitoring) · [Incidents](#incident-checklist) · [Customer data and the DPDP Act](#customer-data-retention-and-the-dpdp-act) · [Performance](performance.md)

---

## Architecture at a glance

```
Browser ──HTTPS──> Vercel (iad1; target bom1)           Neon (aws-us-east-1; target aws-ap-south-1)
                   Next.js 16 server functions  ──TLS──> pooled endpoint (PgBouncer, transaction mode)
                   - pages, server actions, route handlers        │
                   - Better Auth (sessions in our DB)             └─> Postgres primary (+ PITR history)
                   - DAL: src/server/auth/session.ts
                                                         direct endpoint <── migrations, backups, drills
Sentry (optional) <── errors from server and browser
```

- One Postgres database holds everything: tenants (garages), identity (Better Auth tables), operational data, audit log, rate-limit counters. There is no Redis and no queue.
- Every request resolves the session and garage context in `getContext`: Better Auth's session lookup (on the garage app, skipped while its 5-minute signed cookie cache is fresh; the console has no cookie cache), then one round of five small indexed queries (see [performance.md](performance.md)). Each function instance's pool holds `DB_POOL_MAX` connections; a page that fires more statements at once than that waits for a second wave.
- Files: `attachment` holds metadata only. Object storage (S3/R2) is not wired up yet, so there are no file backups to worry about today.
- Email: Resend, sender domain `carvolf.com`. `RESEND_API_KEY` and `EMAIL_FROM` must hold a value on all three projects (garage, console, `api-carvolf`); a person sets them with `sh infrastructure/scripts/set-email-secrets.sh`, which sends a test first and changes nothing else. Never use `set-production-secrets.sh` for this: it replaces the sign-in secrets. As of 24 Dec 2026 they are blank in production, so nothing sends. Quick check: the sign-in page shows the "Forgot Password?" link only when both are set. Until then, invites and password resets are one-time links that an admin shares by hand.
- Two Vercel projects deploy the same code: the garage app and the CarVolf console. See [Garage app and console](#garage-app-and-console).

## Garage app and console

The garage app (`garage.carvolf.com`) and the CarVolf console are separate Vercel projects built from the same repository, branch and database. `APP_SURFACE` tells each deployment which app it is (`packages/authorization/src/surface.ts`):

| | Garage app (`APP_SURFACE=garage`) | Console (`APP_SURFACE=console`) |
| --- | --- | --- |
| Pages | Garage pages. `/admin` returns 404 | `/admin`. Garage pages open only in support mode (Open Garage) |
| Who can sign in | Garage staff. Console admins (active or invited) are refused | Active console admins only. Garage staff are refused |
| `BETTER_AUTH_URL` | `https://garage.carvolf.com` | The console's own address |
| `GARAGE_APP_URL` | Not needed | `https://garage.carvolf.com`: used for links that open in the garage app (staff and owner invites, vehicle QR codes, gate passes) and for the pictures in email previews (allowed in the CSP at build time, so redeploy after changing it) |

- The refusal runs after the password check, so it never tells anyone which emails are admin accounts. The refused session is deleted on the spot, and the page guards in `src/server/auth/session.ts` enforce the same rule on every request.
- Session cookies are host-only, so a sign-in on one app is not a sign-in on the other.
- Production refuses to start without `APP_SURFACE=garage` or `console` (`src/env.ts`). Local development and tests leave it unset (`all`): both apps on one server.
- A person who is both a console admin and garage staff signs in at the console and reaches their garage through support mode. Disabling their console admin record lets them sign in at the garage app again.

**Setting up the console project** (once)

1. Vercel → New Project → import `CarVolf/CVBMS-Garage`, branch `main`, same settings as the garage project (region `bom1`, Node 22, `vercel.json` already skips previews).
2. Environment variables (Production): `APP_SURFACE=console`, `GARAGE_APP_URL=https://garage.carvolf.com`, `BETTER_AUTH_URL=https://<console domain>`, and the same `DATABASE_URL`, `BETTER_AUTH_SECRET` and Sentry values as the garage project. Connect the same Blob store (logo and cover uploads happen in the console).
3. Add the console domain and create its DNS record (CNAME to `cname.vercel-dns.com`).
4. Set `APP_SURFACE=garage` on the garage project, then redeploy both. Open `/api/health` on each.
5. Check: an admin sign-in at the garage app is refused; a staff sign-in at the console is refused; Open Garage from the console opens the garage with the support banner.

## Vercel project

**To set up**

| Setting | Value | Why |
| --- | --- | --- |
| Framework preset | Next.js | Uses `npm run build` |
| Node.js version | 22.x (or the current LTS Vercel offers; the repo needs Node 20+) | |
| Function region | `iad1` (US East) until production moves to India, then `bom1` (Mumbai) | Same region as the production database. Set in `vercel.json` (`"regions"`), which overrides Settings → Functions |
| Runtime | Node.js (default). Don't switch routes to Edge: `pg` and Better Auth need Node | |
| Fluid compute | On (default for new projects) | Instances are reused across requests, so the `pg` pool is reused too |
| Build command | Default (`vercel-build`: migrate, then `next build`) | The garage project migrates before building; the console skips it (see [Deploying](#deploying)) |
| Production branch | `main` | |
| Preview deployments | Off: `vercel.json` `ignoreCommand` runs `scripts/vercel-ignore-build.sh`, which builds only production (`main`) | The Neon integration attaches the production `DATABASE_URL` to Preview too, so a preview would read and write live garage data. Turn previews on only with their own Neon branch and `BETTER_AUTH_URL` |
| Deployment protection | On for preview deployments | Previews must not be public: they can point at a database branch with real data |

### Environment variables

Set these per environment (Production, Preview). Never commit values; `.env.local` is for development only.

| Variable | Secret | Production value | What it does |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | Neon **pooled** connection string (`…-pooler.ap-south-1.aws.neon.tech/…?sslmode=require`) | The app's runtime connection. Pooled = PgBouncer in transaction mode, so many function instances share few Postgres connections |
| `DATABASE_URL_DIRECT` | Yes | Neon **direct** connection string (no `-pooler`) | Not read by the app. Used by the migration step, backups and drills (session features like `pg_dump` snapshots and advisory locks need a direct connection). Store it in the CI/secret store that runs migrations, not necessarily in Vercel |
| `DB_POOL_MAX` | No | `5` on Vercel (default `10`) | Connections per function instance. Each Vercel instance has its own pool; keep it small and let Neon's pooler fan in. Idle connections close after 10 s |
| `BETTER_AUTH_SECRET` | Yes | 32+ random bytes: `openssl rand -base64 32` | Signs session cookies and tokens. Rotating it signs everyone out |
| `BETTER_AUTH_URL` | No | `https://<production domain>` | Public base URL; used for auth callbacks, trusted origins and the set-password links |
| `APP_SURFACE` | No | `garage` on the garage project, `console` on the console project | Which app this deployment serves. Required in production. See [Garage app and console](#garage-app-and-console) |
| `GARAGE_APP_URL` | No | `https://garage.carvolf.com` (console project only) | Garage app address for links the console creates. Required when `APP_SURFACE=console` |
| `NODE_ENV` | No | Set by Vercel to `production` | Disables demo seeding and dev conveniences |
| `BLOB_READ_WRITE_TOKEN` | Yes | Set by Vercel when a Blob store is connected to the project | Uploaded brand logos, garage icons and covers. Unset in production = uploads refused with a message; locally, unset = files saved under `public/uploads` |
| `SENTRY_DSN` | No (treat as config) | From Sentry project settings | Server-side error reporting. Optional: unset = Sentry off |
| `NEXT_PUBLIC_SENTRY_DSN` | No | Same DSN | Browser error reporting. Inlined into client JS at build time |
| `SENTRY_AUTH_TOKEN` | Yes | Sentry org token with release scope | Build-time only: uploads source maps. Optional |

Never set in production or preview: `DEV_LOGIN_AUTOFILL`, `DEV_SKIP_MFA`, `SEED_DEMO_USERS`, `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, `SEED_OWNER_NAME`. They exist only for local development; `DEV_LOGIN_AUTOFILL` would pre-fill a password on the login page.

`src/env.ts` validates the server variables on first use, not at import: `next build` loads every route module and has no runtime secrets, so the build succeeds without them. A missing or malformed value makes every request that touches the database or auth fail with one error naming each bad variable (names only, never values). The build passing does **not** prove the variables are set: after setting or changing them, open `/api/health` on the new deployment before promoting it. The security/reliability work in Phase 8 may add variables there (Sentry, rate limits); keep this table in step with `src/env.ts` and `.env.example`.

## Neon database

**To set up**

1. Create a project in region **AWS Asia Pacific (Mumbai), `aws-ap-south-1`**, Postgres 17 (or the newest major Neon offers; the migrations use nothing version-specific).
2. Default branch `main` = production. Create a role `cvgarage_app` that owns the schema (migrations and the app both use it today; a separate read-only `cvgarage_backup` role for backups is recommended).
3. Copy both connection strings from the dashboard: **pooled** (host contains `-pooler`) for `DATABASE_URL`, **direct** for `DATABASE_URL_DIRECT`.
4. Compute: start with autoscaling 0.25–2 CU. Turn **scale to zero off** for the production branch: a cold start adds ~0.5 s to the first request after idle, which a service counter notices.
5. Point-in-time restore (history retention): set it to the longest the plan allows, **at least 7 days** (at the time of writing Launch allows up to 7 days and Scale up to 30; check Neon's current plan limits). This is the window in which any moment can be restored.

### Connections and the pool

- The app creates one `pg` Pool per server instance with `max: 10` (`src/server/db/index.ts`). With Fluid compute an instance serves many requests, so 10 is per instance, not per request.
- Through the pooled endpoint, Neon accepts up to 10,000 client connections and multiplexes them onto a small number of Postgres connections (sized from the compute's `max_connections`, which grows with CU). Instance count × 10 stays far below 10,000 at our scale.
- Transaction mode means no session state survives between transactions. The app doesn't use session-level `SET`, `LISTEN`, or named prepared statements (node-postgres sends unnamed statements by default), so it's compatible. Keep it that way; anything session-scoped belongs inside a transaction (`set_config(..., true)`).
- Migrations, `pg_dump` and drills use the **direct** endpoint; they're few and short-lived.
- Follow-up for the main codebase (not done here): make the pool size configurable (`DATABASE_POOL_MAX`, default 10; 5 is plenty on Vercel) and set `idleTimeoutMillis` so idle instances release connections sooner.

### What PITR and branches give you

- **Point-in-time restore**: restore the `main` branch, or create a new branch, as of any second inside the retention window.
- **Branches**: copy-on-write copies of the database at a point in time, created in seconds. Use them for restore drills, for testing a risky migration against real data, and for investigating an incident without touching production. Branches with production data hold PII: give them the same access controls and delete them when done.

## Staging

**Not deployed since 8 Dec 2026.** `main` is the only deployment: work goes on a branch, is tested locally and in CI, and is merged into `main` to release. `scripts/vercel-ignore-build.sh` skips every preview, `staging` included, and `vercel.json` turns off Git deployments of `staging` on both projects. `CARVOLF_DEPLOY` was removed from both projects' Preview variables on 8 Dec 2026, so the switch below is off too. The `staging` branch, its Neon database and the other staging Preview variables are kept but unused. What follows is the history of how staging ran.

The `staging` branch was named `development` until 3 Dec 2026 (renamed on GitHub, Neon and Vercel).

**Hosted again since 3 Dec 2026.** Every push to `staging` that changes the garage app deploys a Preview at https://garage-carvolf-git-staging-xcarvolf.vercel.app against the staging database (after a few hours as local only). The console has its own staging Preview at https://volfconsole-carvolf-git-staging-xcarvolf.vercel.app (since 3 Dec 2026), on the same staging database. The switch on each project is `CARVOLF_DEPLOY=staging` in its Preview variables for branch `staging`; delete it to stop hosting that app's staging (the other variables can stay).

### Hosted Preview

Two environments, never mixed. `main` is production. `staging` is testing: it deploys as a Vercel **Preview** of the garage project only, with its own database, so nothing there touches production. Work is committed and pushed to `staging`, tested there, then merged into `main` to release.

| Guard | Where |
| --- | --- |
| Vercel builds production from `main` and a Preview from `staging`; other branches and pull requests are skipped | `scripts/vercel-ignore-build.sh` |
| Only a project whose Preview environment for `staging` sets `CARVOLF_DEPLOY=staging` builds that branch (both projects do) | `scripts/vercel-ignore-build.sh` |
| Staging migrations run on both projects' Preview builds, against the staging database, one at a time under an advisory lock | `scripts/vercel-migrate.sh`, `scripts/migrate-locked.mjs` |
| Staging uses a separate Neon branch with demo data, never production data | Preview variables scoped to the `staging` branch |
| Only members of the Vercel team can open the Preview | Vercel Authentication (Deployment Protection) |

**Address.** https://garage-carvolf-git-staging-xcarvolf.vercel.app, the branch address Vercel gives project `garage-carvolf` for `staging`; it always points at the latest `staging` deployment. Each deployment also gets its own URL, but sign-in works only on the branch address because `BETTER_AUTH_URL` names it. Production uses only garage.carvolf.com. The console's staging address is https://volfconsole-carvolf-git-staging-xcarvolf.vercel.app (the `staging` branch address of project `volfconsole-carvolf`); production uses only volfconsole.carvolf.com.

**Database (done 2 Dec 2026).** Neon project `bms-carvolf` (Singapore, `aws-ap-southeast-1`, the nearest Neon region to Vercel's `bom1`). Branch `main` is production; branch `staging` is this environment's database, with demo data only. It was migrated and seeded with `SEED_DEMO_USERS=true` and the test logins from `.env.preprod.local` (gitignored; it lives in the old `CVBMS-Garage` folder beside this repo). Sign in as `<role>@preprod.carvolf.test` (for example `superadmin@` or `owner@`) with that file's `SEED_OWNER_PASSWORD`; production accounts don't exist here. To rebuild it, reset the `staging` branch from `main` in Neon, then from `apps/garage` with its direct URL run `pnpm exec drizzle-kit migrate` and `pnpm db:seed` with `SEED_DEMO_USERS=true`. `pnpm db:demo` refuses any non-local database. After that, the Preview build applies new migrations on every push to `staging`.

**Variables.** Project `garage-carvolf` → Settings → Environment Variables, environment **Preview**, branch **`staging`**. Never copy a production value:

| Variable | Value |
| --- | --- |
| `CARVOLF_DEPLOY` | `staging` |
| `APP_SURFACE` | `garage` |
| `DATABASE_URL` | Neon project `bms-carvolf`, branch `staging`, **pooled** URL |
| `DATABASE_URL_UNPOOLED` | Optional. If set, it must be the same host and database as `DATABASE_URL`, or the build fails. Migrations always use `DATABASE_URL` with `-pooler` dropped |
| `BETTER_AUTH_SECRET` | A new value (`openssl rand -base64 32`), not production's |
| `BETTER_AUTH_URL` | `https://garage-carvolf-git-staging-xcarvolf.vercel.app` |
| `SENTRY_ENVIRONMENT` | `staging` (only if Sentry DSNs are set) |

Leave `RESEND_API_KEY` unset, so testing never emails real people. Without `BLOB_READ_WRITE_TOKEN`, uploads (logos, photos) don't work on the Preview; to test them, create a separate Blob store for staging and connect it to Preview only. Vercel Cron jobs run only on production. The team is on the Hobby plan, so staging and production share one usage allowance: push `staging` in batches. Check the Preview at `/api/health`: it reports the deployed commit.

**Console variables.** Project `volfconsole-carvolf`, environment **Preview**, branch **`staging`**: `CARVOLF_DEPLOY=staging`, `APP_SURFACE=console`, the same staging `DATABASE_URL` as the garage Preview, its own new `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL=https://volfconsole-carvolf-git-staging-xcarvolf.vercel.app` and `GARAGE_APP_URL=https://garage-carvolf-git-staging-xcarvolf.vercel.app`. Console sign-in asks for an authenticator code, so each staging admin sets up MFA on first sign-in.

## Deploying

Migrations run **before** the new code serves traffic, as the first step of each project's production build (`vercel-build` → `scripts/vercel-migrate.sh` → `next build`). The app never migrates itself at runtime (cold starts racing to migrate and partial failures mid-request are avoided). A failed migration fails the build, so the previous deployment keeps serving.

### Routine deploy

1. Merge to `main`. Vercel builds; CI runs typecheck, lint and tests.
2. Each project's production build applies any new file in `drizzle/` before `next build` (look for `migrate:` lines in the build log). It always migrates the database the app reads: `DATABASE_URL` with `-pooler` dropped from the host (Neon's direct endpoint). If `DATABASE_URL_UNPOOLED`, `DATABASE_URL_DIRECT` or `DATABASE_APP_URL` names a different host or database, the build fails before migrating: on 8 Dec 2026 a Neon store attached in Vercel set `DATABASE_URL_UNPOOLED` to another project, the build migrated that one, and production returned 500 to everyone signed in until the migrations were applied by hand. `drizzle-kit migrate` applies pending files in order, each in a transaction, and records them in `drizzle.__drizzle_migrations`.
3. Both projects migrate, because on the Hobby plan Vercel runs their builds one after the other, console first: a console build that skipped migrating went live on the old schema. `scripts/migrate-locked.mjs` holds a Postgres advisory lock around `drizzle-kit migrate`, so overlapping builds wait for each other and the second finds nothing pending. `scripts/check-schema-current.mjs` then confirms the database has the newest migration in this commit's journal, or fails the build.
4. The production deployment goes live once the build passes.
5. Watch Sentry and `/api/health` for 15 minutes. `/api/health` returns 503 with `schema: "mismatch"` if the code declares an auth-table column the database lacks.

Don't attach a Vercel storage integration (Neon, Postgres) to either project: it adds a `DATABASE_URL_*` set for its own database. The build now refuses that, but the variables also put that store's credentials into production.

To migrate by hand (a fix outside a deploy, or a build that couldn't reach the database), run `sh scripts/migrate-production.sh` in the `CarVolf` folder on a trusted machine. It asks for the direct URL without showing it and refuses pooled or local URLs.

### Writing migrations that deploy safely

The old code keeps serving while the migration runs and until the new deployment is promoted, so every migration must work with both the old and the new code ("expand, then contract"):

- Add columns as nullable or with a default; backfill in a later step; add `NOT NULL` after.
- Never rename or drop a column the running code reads in the same release. Stop reading it in release N, drop it in release N+1.
- Create indexes on big tables with `CREATE INDEX CONCURRENTLY` (hand-edit the generated SQL and put each such statement in its own migration file, because `CONCURRENTLY` can't run inside a transaction). At today's pilot volume a plain `CREATE INDEX` takes well under a second and is fine; `0006_performance_indexes` uses plain `CREATE INDEX`.
- Test the migration on a Neon branch of production first when it rewrites data or touches a large table.

## Rolling back

**App only (most incidents):** Vercel → Deployments → previous production deployment → **Instant Rollback**. Takes seconds. Safe whenever the database schema is still compatible with the older code, which the expand/contract rule above guarantees.

**Database schema:** there are no automatic down-migrations. Options, in order of preference:

1. Roll forward: write a new migration that undoes the change (e.g. `DROP INDEX`, re-add a column). For index-only migrations like `0006`, rollback is `DROP INDEX IF EXISTS …` for each index; they can be dropped at any time without data loss.
2. If data was damaged (a bad backfill, a mistaken delete): restore with Neon PITR. Prefer **restoring into a new branch** at a timestamp just before the damage, verify it (drill steps below), then either copy the affected rows back to `main` or, if the damage is broad, make that branch the new primary (Neon "Restore" on `main` replaces it in place and keeps the old state as a backup branch for the retention period). Any writes made after the restore point are lost from the restored copy; list them from `activity_log` before switching.

Whatever the path, record the timeline in the incident notes.

## First production setup

Run once, from a trusted machine, after the Neon project exists and before anyone signs in.

1. Apply migrations: `DATABASE_URL="$DATABASE_URL_DIRECT" npx drizzle-kit migrate`.
2. Load master data and create the first Super Admin. From the repository root, run `sh infrastructure/scripts/bootstrap-production-admin.sh`: it asks for the email and name, takes the production branch's direct URL from the Neon CLI (`neonctl`, signed in to the account that owns `quiet-cherry-82250960`) and runs the command below. Vercel can't supply the URL: `DATABASE_URL` there is Sensitive, and `vercel env pull` returns it as `[SENSITIVE]`. By hand:
   ```bash
   DATABASE_URL="$DATABASE_URL_DIRECT" \
   BETTER_AUTH_SECRET="<production secret>" BETTER_AUTH_URL="https://<production domain>" NODE_ENV=production \
     npx tsx --conditions=react-server scripts/bootstrap-production.ts --email <founder email> --name "<Full Name>"
   ```
   - Loads states and cities, the vehicle master, the service master, the parts taxonomy and the four plans (`scripts/lib/masters.ts`, shared with the dev seed). Idempotent.
   - Creates the user **without a password** and prints a one-time set-password link (72 hours). Nothing usable is stored: only the SHA-256 of the token. Open the link, set the password, sign in at the console. Run this with `BETTER_AUTH_URL` set to the console's address so the link opens there.
   - Never creates a demo garage or demo logins; it refuses to run with `SEED_DEMO_USERS=true`. Re-running after a Super Admin is active does nothing except reload masters.
   - The printed link is a credential until used. Don't paste it into tickets or chat; if it leaks, run the script again (it replaces the token) or have another Super Admin disable the invite.
3. Further CarVolf admins: invite them from the console (Admins). Garages: onboard from the console (Garages → New Garage), which creates the owner and prints their set-password link.

Do **not** run `npm run db:seed` against production. It is the development seed.

## Backups and restore drill

Three layers:

| Layer | What | Recovery point | Use for |
| --- | --- | --- | --- |
| Neon PITR | Continuous WAL history on Neon | Any second within the retention window (7–30 days) | Almost every restore: bad deploy, mistaken delete, corruption |
| Neon branches | Instant copy at a timestamp | Same window | Drills, investigation, testing migrations on real data |
| Logical dump (`scripts/db-backup.sh`) | `pg_dump -Fc` file kept **outside Neon** | Time of the dump (daily) | Provider outage or account loss, older-than-window restores, moving providers |

### Daily logical backup

```bash
BACKUP_DATABASE_URL="$DATABASE_URL_DIRECT" BACKUP_GPG_RECIPIENT=<key id> scripts/db-backup.sh /secure/backups
```

- Writes `cvgarage-<UTC stamp>.dump` (custom format, compressed), a `.manifest.json` (row counts, latest invoice and payment, from `scripts/db-verify.ts`) and a `.sha256`.
- With `BACKUP_GPG_RECIPIENT` the dump is encrypted with gpg and the plaintext removed. Keep the private key offline with two named custodians.
- Storage: a private bucket in an India region (e.g. S3 `ap-south-1`) with server-side encryption (SSE-KMS), versioning, object lock or MFA delete, and a lifecycle rule: keep dailies 35 days, month-end copies 12 months. Restrict read access to the two custodians. The dump contains customer PII.
- Run it from a scheduled CI job (GitHub Actions cron) with the PostgreSQL client tools installed (`pg_dump` major version ≥ the server's).
- Prefer a dedicated read-only role for backups (`GRANT pg_read_all_data`).

### Restore drill

Run **monthly**, after any change to backup tooling, and before go-live. The point is to prove a restore works and to know how long it takes.

The commands below run from `apps/garage`; the scripts also work from any other directory (call them by path, e.g. `apps/garage/scripts/db-restore-drill.sh` from the repo root). They read migrations from `packages/database/drizzle`. Relative file paths are taken from the directory you run them in.

Slow link to the database (India to Neon in US East): Node gives each IPv4/IPv6 address 250 ms by default, then fails with an empty error. The scripts raise this to 3 s themselves and pass `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=3000` to `drizzle-kit`. If a connection still times out they print each address tried and how to raise it further.

**From a Neon point in time** (tests PITR):
1. Neon console → Branches → Create branch → parent `main`, "Point in time": pick a timestamp from yesterday. Or use the Neon CLI: `neonctl branches create --name drill-YYYY-MM-DD --parent <point in time>` (check `neonctl branches create --help` for how to give the timestamp).
2. `SCRATCH_DATABASE_URL=<branch direct URL> scripts/db-restore-drill.sh --neon-branch` — applies pending migrations and runs the verification set.
3. Delete the branch.

**From the latest logical dump** (tests the off-Neon copy):
1. Create an empty scratch database (a fresh Neon branch emptied with `drop schema public cascade; create schema public;`, or a local Postgres).
2. `SCRATCH_DATABASE_URL=<scratch URL> scripts/db-restore-drill.sh /secure/backups/cvgarage-<stamp>.dump.gpg`
3. Drop the scratch database.

**Without the PostgreSQL client tools:** `npx tsx scripts/db-restore-drill.ts --source <url> --target <empty scratch url>` takes a consistent logical backup with the `pg` package (gzipped NDJSON, one REPEATABLE READ snapshot, manifest from the same snapshot) and restores it into the scratch database, then verifies. `--from <file>` restores an existing file. The restore:
1. Applies the migrations the backup had (the manifest's count), so the tables match the backup's shape. A backup with more migrations than the checkout is refused: check out a newer commit.
2. Clears the rows those migrations seed (`facility_master`, `fuel_master`, `inventory_master` and the like): the backup holds the source's own copy, edits and deletions included. Clearing and loading run in one transaction.
3. Loads the rows, then applies any newer migrations over them, as a deploy would. Rows those migrations add or remove are listed and counted into the expected totals.

**What the verification checks** (`scripts/db-verify.ts`, exit code 1 on FAIL):

| Check | FAIL when |
| --- | --- |
| Migrations applied | Fewer recorded migrations than entries in `packages/database/drizzle/meta/_journal.json` |
| Tables present | A table in the manifest is missing |
| Row counts match manifest | Counts differ by more than 0.1% (smaller drift is a WARN: a manifest taken separately from `pg_dump` can trail a busy database by a few rows) |
| Latest invoice / payment | Differ from the manifest (WARN) |
| Sequence counters past max numbers | Any `document_sequence.next_value` ≤ the highest number already issued in that series (the next document would collide) |
| Referential spot checks | Orphan jobs, invoices or payment allocations |

**Record after each drill** (append to the table below): date, source (PITR timestamp or dump file), who ran it, total time, rows restored, result, follow-ups. Our recovery time objective for the pilot is 1 hour and recovery point objective is 5 minutes (PITR); the drill time shows whether the RTO holds.

| Date | Source | By | Time | Rows | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 14 Nov 2026 | Synthetic perf database (PGlite, 3.25M rows, 67 tables), Node path `scripts/db-restore-drill.ts`, into an empty in-memory PGlite | Phase 8 setup (no production yet) | 79 s: backup 32 s (155 MB gzipped), migrations 0.1 s, load 46 s | 3,247,958 | PASS, 0 warnings | `pg_dump`/`pg_restore` not installed locally, so the `.sh` path is untested; run it on the first CI backup. A deliberately broken invoice counter made the verifier FAIL as expected |
| 7 Dec 2026 | Local PGlite seeded with `db:seed` and `db:demo` (no production data), after fixing the scripts for the monorepo layout | Claude Code session | Under 1 s each | 4,224 | PASS, 0 warnings | Node path from `apps/garage`, the repo root and outside the repo. A backup at 30 of 36 migrations restored and passed with the 6 newer migrations applied (204 seeded rows added). `.sh` drill in `--neon-branch` mode on the same local database |
| 7 Dec 2026 | Local PostgreSQL 18.7 (same version as production) seeded with `db:seed` and `db:demo`, `scripts/db-backup.sh` then `scripts/db-restore-drill.sh <dump>` into an empty database; Node path on the same server | Claude Code session | 2 s (dump 444 KB) | 4,224 | PASS, 0 warnings | First run of the `pg_dump`/`pg_restore` path, with the PostgreSQL 18.7 client tools. Without `BACKUP_GPG_RECIPIENT` (gpg not installed), so the gpg encrypt/decrypt steps are still untested. `pg_dump` against `pglite-server` breaks the local PGlite server for every later connection (it sets `search_path` to empty in PGlite's shared session): drill the `.sh` path on a real Postgres |

## Monitoring

| Signal | Where | Alert when |
| --- | --- | --- |
| Uptime and database reachability | `GET /api/health` (added by the Phase 8 reliability work) from an external uptime checker every 1 minute | 2 consecutive failures |
| Errors | Sentry (server + browser), if the DSNs are set | New issue in production; error rate > 1% of requests over 5 minutes |
| Function latency and failures | Vercel → Observability | p95 server response > 1.5 s for 10 minutes; 5xx > 1% |
| Database | Neon → Monitoring: CPU, RAM, connections, working-set fits in memory (local file cache hit rate), storage | CPU > 80% for 15 minutes; connections > 80% of the limit; storage growing faster than the plan |
| Slow queries | Neon: enable `pg_stat_statements` (`create extension pg_stat_statements;`) and review the top 20 by total time weekly | A query from [performance.md](performance.md) regresses past 2× its recorded time |
| Backups | The CI job's own status | Daily backup job fails or is skipped |

Re-run the performance pass (`scripts/perf-seed.ts` + `tests/integration/perf-explain.test.ts`, see [performance.md](performance.md)) when a list or dashboard query changes shape.

## Incident checklist

1. **Acknowledge** in the team channel: who is on it, what's broken, since when.
2. **Scope**: one garage or all? One screen or the whole app? Check `/api/health`, Sentry, Vercel and Neon status pages.
3. **Recent change?** If a deploy went out in the last hour, Instant Rollback the app first, investigate after.
4. **Database**: Neon Monitoring for CPU, connections, locks. `select pid, state, wait_event, now() - query_start as age, left(query, 120) from pg_stat_activity where state <> 'idle' order by age desc;` A long-running query can be stopped with `select pg_cancel_backend(<pid>);`.
5. **Data damage** (wrong totals, missing records): stop the cause first (rollback, disable the feature), then follow [Rolling back → Database](#rolling-back). Don't hand-edit invoices or stock: issued invoices are immutable and stock only changes through the ledger.
6. **Security incident** (suspected account takeover, data exposure): rotate `BETTER_AUTH_SECRET` (signs everyone out), revoke sessions (`delete from session where user_id = …`), rotate the Neon role password and update `DATABASE_URL` in Vercel. Under the DPDP Act a personal data breach must be reported to the Data Protection Board and to affected people; escalate to the founder immediately.
7. **Communicate** to affected garages: what happened, what they should do, when it's fixed.
8. **Write it up** within two working days: timeline, cause, fix, follow-ups.

## Customer data, retention and the DPDP Act

This is an engineering summary of where personal data lives, not legal advice. Have counsel confirm the retention periods and the privacy notice before the pilot.

**Roles.** Each garage is the data fiduciary for its customers' data; CarVolf processes it on the garage's behalf (data processor). For garage staff logins and CarVolf's own admins, CarVolf is the fiduciary. The garage agreement should say this.

**What we store**

| Data | Table(s) | Notes |
| --- | --- | --- |
| Customer identity and contact | `customer` (name, phone, WhatsApp, email, date of birth, gender, address, GSTIN, notes, tags, marketing consent) | `marketing_opt_in` records the consent source and time; null = no consent |
| Vehicles | `vehicle`, `vehicle_ownership` | Registration number, VIN, engine number, insurance policy number, expiry dates |
| Service history | `job`, `job_event`, `inspection*`, `estimate*`, `work_order*`, `qc_check*`, `delivery`, `rwr_case` | Complaints and free-text notes can contain personal details |
| Gate pass receiver | `gate_pass` | Receiver name and phone, ID proof **type and last 4 characters only** (full Aadhaar/PAN never stored), OTP stored as a hash |
| Billing | `invoice` (customer name, GSTIN, billing address snapshot), `invoice_line`, `payment`, `payment_allocation` | UTR / cheque / card last 4 in `payment.reference`; no card numbers |
| Staff | `staff` (phone, email, salary, emergency contact), `staff_attendance` | |
| Logins | `user`, `account` (password hash), `session` (IP, user agent), `verification` (hashed tokens) | Better Auth |
| Audit | `activity_log` (actor, IP, user agent, before/after JSON of changes) | Before/after snapshots copy personal fields |
| Notifications | `notification` (titles can include customer names) | |
| Backups | Neon PITR history (7–30 days), logical dumps (35 days / 12 months) | Deleted data remains here until it ages out |

All of it is in Neon, Mumbai region, and in backups in an India-region bucket.

**Retention.** GST law requires invoices and the accounts behind them to be kept for 72 months from the due date of the annual return for that year (CGST Act s.36), and a company garage must keep its books of account for 8 years (Companies Act s.128). Plan on 8 years from the end of the financial year. So invoices, their lines and payments can't be deleted on request inside that period; they can be minimised. Suggested policy: service history and customer records live while the garage is a customer; after a garage leaves, export to them and delete 90 days later, keeping only GST-required invoice data. Notifications older than 1 year and sessions past expiry can be purged on a schedule (not built yet).

**Data principal requests (access, correction, erasure)** come to the garage, which asks CarVolf when it can't act in the app.

| Request | What exists today | What's missing |
| --- | --- | --- |
| Access / export | Customer and vehicle detail screens show the record and history; invoice PDFs/prints; CSV exports of lists (the `…/export` route handlers on `src/server/export.ts`; each is audited as `export` in the activity log) | A one-click "export everything about this customer" (JSON/CSV bundle across customer, vehicles, jobs, invoices, payments, gate passes). Until then: run the queries in the appendix below on a read replica or branch |
| Correction | Edit customer and vehicle in the app (audited) | Issued invoices are immutable by design: corrections are void + reissue |
| Erasure | Archive (soft delete: `deleted_at`) on customers and vehicles. Archived records are hidden but kept | A real erasure path: anonymise the customer row (name → "Erased customer", phone/email/address/DOB/GSTIN cleared), clear free-text notes on their jobs, and scrub `activity_log` before/after snapshots for that entity, while keeping invoice amounts and numbers for GST. Not built; needs a product decision and a script |
| Withdraw marketing consent | Edit the customer (clear marketing consent) | Campaigns don't exist yet (R2); when they do, they must check consent |

Backups: an erased customer still exists in PITR history and dumps until they expire. State the backup retention in the privacy notice.

**Appendix: export one customer's data (manual, until the feature exists)**

Run against a Neon branch, replacing the ids:

```sql
-- garage and customer ids from the app URL / console
select * from customer where garage_id = :g and id = :c;
select * from vehicle where garage_id = :g and customer_id = :c;
select * from vehicle_ownership where garage_id = :g and customer_id = :c;
select * from job where garage_id = :g and customer_id = :c order by checked_in_at;
select e.* from job_event e join job j on j.id = e.job_id where j.garage_id = :g and j.customer_id = :c;
select * from invoice where garage_id = :g and customer_id = :c order by issued_at;
select * from payment where garage_id = :g and customer_id = :c order by received_at;
select gp.receiver_name, gp.receiver_phone, gp.id_proof_type, gp.id_proof_last4, gp.created_at
  from gate_pass gp join delivery d on d.id = gp.delivery_id join job j on j.id = d.job_id
  where j.garage_id = :g and j.customer_id = :c;
```
